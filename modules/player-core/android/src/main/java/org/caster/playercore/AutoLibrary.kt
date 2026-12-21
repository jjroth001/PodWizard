@file:OptIn(UnstableApi::class)

package org.caster.playercore

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.CommandButton
import androidx.media3.session.LibraryResult
import androidx.media3.session.MediaLibraryService.LibraryParams
import androidx.media3.session.MediaLibraryService.MediaLibrarySession
import androidx.media3.session.MediaSession
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionResult
import com.google.common.collect.ImmutableList
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * What Android Auto (and other media browsers) can browse: a snapshot the app writes to
 * `auto.json` with its lists (Up Next, In progress, New, Downloads, playlists, podcasts).
 * Reading a file, not the app's database, keeps the database single-writer.
 */
internal object AutoLibrary {
  const val ROOT = "root"
  const val CMD_SPEED = "caster.speed"
  const val CMD_BOOKMARK = "caster.bookmark"
  private val SPEEDS = listOf(1f, 1.2f, 1.5f, 1.8f, 2f, 0.8f)

  private data class Episode(
    val id: String,
    val title: String,
    val subtitle: String?,
    val artwork: String?,
    val uri: String,
    val positionMs: Long,
    val speed: Float? = null,
    val trimSilence: String? = null,
    val volumeBoost: Boolean? = null,
    val skipStartMs: Long = 0L,
  )

  private data class Node(val id: String, val title: String, val artwork: String?, val children: List<Node>, val episodes: List<String>)

  private val mainHandler = Handler(Looper.getMainLooper())
  @Volatile private var revision = 0L
  private var loadedRevision = -1L
  private var loadedAt = 0L
  private var root: Node = Node(ROOT, "Pod Wizard", null, emptyList(), emptyList())
  private val nodes = HashMap<String, Node>()
  private val episodes = HashMap<String, Episode>()

  fun file(context: Context) = File(context.filesDir, "auto.json")

  @Synchronized
  fun write(context: Context, json: String) {
    val f = file(context)
    val part = File(f.path + ".part")
    part.writeText(json)
    if (!part.renameTo(f)) {
      f.writeText(json)
      part.delete()
    }
    revision++
    mainHandler.post {
      (PlayerCore.session as? MediaLibrarySession)?.let { s ->
        listOf(ROOT, "upnext", "progress", "new", "downloads", "playlists", "podcasts").forEach {
          runCatching { s.notifyChildrenChanged(it, Int.MAX_VALUE, null) }
        }
      }
    }
  }

  private var appContext: Context? = null

  @Synchronized
  private fun load(context: Context) {
    appContext = context.applicationContext
    val f = file(context)
    if (!f.exists() || (loadedRevision == revision && f.lastModified() == loadedAt)) return
    loadedRevision = revision
    loadedAt = f.lastModified()
    nodes.clear()
    episodes.clear()
    val json = runCatching { JSONObject(f.readText()) }.getOrNull() ?: return
    fun parseEpisodes(array: JSONArray?): List<String> {
      if (array == null) return emptyList()
      return (0 until array.length()).map { i ->
        val e = array.getJSONObject(i)
        val id = "ep:${e.getLong("id")}"
        val speed =
          if (e.has("speed") && !e.isNull("speed")) {
            e.optDouble("speed", Double.NaN).takeIf { !it.isNaN() }?.toFloat()
          } else null
        val trimSilence =
          if (e.has("trimSilence") && !e.isNull("trimSilence")) {
            e.optString("trimSilence").ifEmpty { null }
          } else null
        val volumeBoost =
          if (e.has("volumeBoost") && !e.isNull("volumeBoost")) {
            e.optBoolean("volumeBoost")
          } else null
        val skipStartMs =
          if (e.has("skipStartMs") && !e.isNull("skipStartMs")) {
            e.optLong("skipStartMs", 0L).coerceAtLeast(0L)
          } else 0L
        episodes[id] = Episode(
          id,
          e.getString("title"),
          e.optString("podcast").ifEmpty { null },
          e.optString("artwork").ifEmpty { null },
          e.getString("uri"),
          e.optLong("positionMs", 0),
          speed,
          trimSilence,
          volumeBoost,
          skipStartMs,
        )
        id
      }
    }
    fun parseNode(o: JSONObject): Node {
      val children = o.optJSONArray("children")?.let { a -> (0 until a.length()).map { parseNode(a.getJSONObject(it)) } } ?: emptyList()
      val node = Node(o.getString("id"), o.getString("title"), o.optString("artwork").ifEmpty { null }, children, parseEpisodes(o.optJSONArray("episodes")))
      nodes[node.id] = node
      return node
    }
    val sections = json.optJSONArray("sections") ?: JSONArray()
    root = Node(ROOT, "Pod Wizard", null, (0 until sections.length()).map { parseNode(sections.getJSONObject(it)) }, emptyList())
    nodes[ROOT] = root
  }

  private fun folderItem(node: Node): MediaItem =
    MediaItem.Builder()
      .setMediaId(node.id)
      .setMediaMetadata(
        MediaMetadata.Builder()
          .setTitle(node.title)
          .setArtworkUri(appContext?.let { Artwork.uriFor(it, node.artwork) })
          .setIsBrowsable(true)
          .setIsPlayable(false)
          .setMediaType(if (node.id.startsWith("pod:")) MediaMetadata.MEDIA_TYPE_PODCAST else MediaMetadata.MEDIA_TYPE_FOLDER_MIXED)
          .build()
      )
      .build()

  private fun episodeItem(e: Episode): MediaItem =
    MediaItem.Builder()
      .setMediaId(e.id)
      .setUri(e.uri)
      .setMediaMetadata(
        MediaMetadata.Builder()
          .setTitle(e.title)
          .setArtist(e.subtitle)
          .setAlbumTitle(e.subtitle)
          .setArtworkUri(appContext?.let { Artwork.uriFor(it, e.artwork) })
          .setIsBrowsable(false)
          .setIsPlayable(true)
          .setMediaType(MediaMetadata.MEDIA_TYPE_PODCAST_EPISODE)
          .build()
      )
      .build()

  /** The engine's own ids are the bare episode ids. */
  private fun forPlayer(e: Episode): MediaItem = episodeItem(e).buildUpon().setMediaId(e.id.removePrefix("ep:")).build()

  /**
   * Who may browse your library (podcasts, Up Next, what you're partway through) and use the
   * speed and bookmark buttons: Pod Wizard itself, the system's media controls, Android Auto,
   * and system apps Android itself trusts (Bluetooth, for car stereos). Any other app may still
   * play, pause and skip, like headphone buttons, but can't read the library.
   */
  private fun trusted(context: Context, session: MediaSession, controller: MediaSession.ControllerInfo) =
    controller.packageName == context.packageName ||
      controller.isTrusted ||
      session.isMediaNotificationController(controller) ||
      session.isAutoCompanionController(controller) ||
      session.isAutomotiveController(controller)

  fun callback(context: Context) =
    object : MediaLibrarySession.Callback {
      override fun onConnect(session: MediaSession, controller: MediaSession.ControllerInfo): MediaSession.ConnectionResult {
        if (!trusted(context, session, controller)) {
          val playerCommands = Player.Commands.Builder()
            .addAll(
              Player.COMMAND_PLAY_PAUSE,
              Player.COMMAND_SEEK_BACK,
              Player.COMMAND_SEEK_FORWARD,
              Player.COMMAND_SEEK_TO_NEXT,
              Player.COMMAND_SEEK_TO_PREVIOUS,
              Player.COMMAND_STOP,
            )
            .build()
          return MediaSession.ConnectionResult.AcceptedResultBuilder(session)
            .setAvailableSessionCommands(MediaSession.ConnectionResult.DEFAULT_SESSION_COMMANDS)
            .setAvailablePlayerCommands(playerCommands)
            .build()
        }
        val commands = MediaSession.ConnectionResult.DEFAULT_SESSION_AND_LIBRARY_COMMANDS.buildUpon()
          .add(SessionCommand(CMD_SPEED, Bundle.EMPTY))
          .add(SessionCommand(CMD_BOOKMARK, Bundle.EMPTY))
          .build()
        return MediaSession.ConnectionResult.AcceptedResultBuilder(session)
          .setAvailableSessionCommands(commands)
          .build()
      }

      override fun onCustomCommand(
        session: MediaSession,
        controller: MediaSession.ControllerInfo,
        customCommand: SessionCommand,
        args: Bundle,
      ): ListenableFuture<SessionResult> {
        val player = PlayerCore.current()
        when (customCommand.customAction) {
          CMD_SPEED -> {
            val current = player?.playbackParameters?.speed ?: 1f
            val next = SPEEDS[(SPEEDS.indexOfFirst { kotlin.math.abs(it - current) < 0.01f } + 1) % SPEEDS.size]
            PlayerCore.setSpeed(next)
          }
          CMD_BOOKMARK -> PlayerCore.bookmarkFromOutside(context)
        }
        return Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS))
      }

      override fun onMediaButtonEvent(
        session: MediaSession,
        controllerInfo: MediaSession.ControllerInfo,
        intent: Intent,
      ): Boolean = HeadsetButtons.handle(intent)

      override fun onGetLibraryRoot(
        session: MediaLibrarySession,
        browser: MediaSession.ControllerInfo,
        params: LibraryParams?,
      ): ListenableFuture<LibraryResult<MediaItem>> {
        if (!trusted(context, session, browser)) {
          return Futures.immediateFuture(LibraryResult.ofError(LibraryResult.RESULT_ERROR_PERMISSION_DENIED))
        }
        val item = synchronized(this@AutoLibrary) {
          load(context)
          folderItem(root)
        }
        return Futures.immediateFuture(LibraryResult.ofItem(item, params))
      }

      override fun onGetChildren(
        session: MediaLibrarySession,
        browser: MediaSession.ControllerInfo,
        parentId: String,
        page: Int,
        pageSize: Int,
        params: LibraryParams?,
      ): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> {
        if (!trusted(context, session, browser)) {
          return Futures.immediateFuture(LibraryResult.ofError(LibraryResult.RESULT_ERROR_PERMISSION_DENIED))
        }
        val all = synchronized(this@AutoLibrary) {
          load(context)
          val node = nodes[parentId] ?: return@synchronized null
          node.children.map(::folderItem) + node.episodes.mapNotNull { episodes[it] }.map(::episodeItem)
        } ?: return Futures.immediateFuture(LibraryResult.ofError(LibraryResult.RESULT_ERROR_BAD_VALUE))
        val from = (page * pageSize).coerceAtMost(all.size)
        val to = (from + pageSize).coerceAtMost(all.size)
        return Futures.immediateFuture(LibraryResult.ofItemList(all.subList(from, to), params))
      }

      override fun onGetItem(
        session: MediaLibrarySession,
        browser: MediaSession.ControllerInfo,
        mediaId: String,
      ): ListenableFuture<LibraryResult<MediaItem>> {
        if (!trusted(context, session, browser)) {
          return Futures.immediateFuture(LibraryResult.ofError(LibraryResult.RESULT_ERROR_PERMISSION_DENIED))
        }
        val item = synchronized(this@AutoLibrary) {
          load(context)
          episodes[mediaId]?.let(::episodeItem) ?: nodes[mediaId]?.let(::folderItem)
        }
        return Futures.immediateFuture(
          item?.let { LibraryResult.ofItem(it, null) } ?: LibraryResult.ofError(LibraryResult.RESULT_ERROR_BAD_VALUE)
        )
      }

      override fun onAddMediaItems(
        mediaSession: MediaSession,
        controller: MediaSession.ControllerInfo,
        mediaItems: MutableList<MediaItem>,
      ): ListenableFuture<MutableList<MediaItem>> {
        if (!trusted(context, mediaSession, controller)) {
          return Futures.immediateFuture(mutableListOf())
        }
        val resolved = synchronized(this@AutoLibrary) {
          load(context)
          mediaItems.mapNotNull { item ->
            episodes[item.mediaId]?.let(::forPlayer)
              ?: item.takeIf { it.localConfiguration != null } // already playable (from the app)
          }
        }
        return Futures.immediateFuture(resolved.toMutableList())
      }

      override fun onSetMediaItems(
        mediaSession: MediaSession,
        controller: MediaSession.ControllerInfo,
        mediaItems: MutableList<MediaItem>,
        startIndex: Int,
        startPositionMs: Long,
      ): ListenableFuture<MediaSession.MediaItemsWithStartPosition> {
        if (!trusted(context, mediaSession, controller)) {
          return Futures.immediateFuture(MediaSession.MediaItemsWithStartPosition(emptyList(), 0, 0L))
        }
        val (resolved, pickedEp, position) = synchronized(this@AutoLibrary) {
          load(context)
          val base = mediaItems.mapNotNull { item ->
            episodes[item.mediaId]?.let(::forPlayer) ?: item.takeIf { it.localConfiguration != null }
          }.toMutableList()
          val firstId = mediaItems.firstOrNull()?.mediaId
          val picked = firstId?.let { episodes[it] }
          if (mediaItems.size == 1 && firstId != null && picked != null) {
            val upNextIds = nodes["upnext"]?.episodes ?: emptyList()
            val idx = upNextIds.indexOf(firstId)
            val remainingIds =
              if (idx >= 0) upNextIds.drop(idx + 1)
              else upNextIds.filter { it != firstId }
            for (epId in remainingIds) {
              episodes[epId]?.let { base.add(forPlayer(it)) }
            }
          }
          // Picked in the car: resume where the app last saved this episode.
          val resume = picked?.positionMs
          var pos = if (startPositionMs == C.TIME_UNSET && resume != null) resume else startPositionMs
          if (picked != null && picked.skipStartMs > 0L && pos < picked.skipStartMs) {
            pos = picked.skipStartMs
          }
          Triple(base as List<MediaItem>, picked, pos)
        }
        if (pickedEp != null) {
          val applySettings = Runnable {
            pickedEp.speed?.let { PlayerCore.setSpeed(it) }
            pickedEp.trimSilence?.let { level ->
              PlayerCore.setTrimLevel(
                when (level) {
                  "mild" -> TrimLevel.MILD
                  "aggressive" -> TrimLevel.AGGRESSIVE
                  else -> TrimLevel.OFF
                }
              )
            }
            pickedEp.volumeBoost?.let { PlayerCore.setVolumeBoost(it) }
          }
          if (Looper.myLooper() == Looper.getMainLooper()) applySettings.run()
          else mainHandler.post(applySettings)
        }
        return Futures.immediateFuture(
          MediaSession.MediaItemsWithStartPosition(resolved, if (startIndex == C.INDEX_UNSET) 0 else startIndex, position)
        )
      }
    }

  /** Car and notification buttons beyond skip: change speed, add a bookmark. */
  fun extraButtons(): List<CommandButton> =
    listOf(
      CommandButton.Builder(CommandButton.ICON_PLAYBACK_SPEED)
        .setDisplayName("Speed")
        .setSessionCommand(SessionCommand(CMD_SPEED, Bundle.EMPTY))
        .setSlots(CommandButton.SLOT_OVERFLOW)
        .build(),
      CommandButton.Builder(CommandButton.ICON_BOOKMARK_UNFILLED)
        .setDisplayName("Bookmark")
        .setSessionCommand(SessionCommand(CMD_BOOKMARK, Bundle.EMPTY))
        .setSlots(CommandButton.SLOT_OVERFLOW)
        .build(),
    )
}
