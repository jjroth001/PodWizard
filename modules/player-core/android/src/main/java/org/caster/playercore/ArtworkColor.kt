package org.caster.playercore

import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.palette.graphics.Palette
import java.io.File

/** The colour a cover art "reads as", for tinting the player and podcast pages. */
internal object ArtworkColor {
  private const val NO_COLOR = "-"
  private val cache = LruCache<String, String>(256)

  fun of(url: String): String? {
    synchronized(cache) {
      cache.get(url)?.let { return if (it == NO_COLOR) null else it }
    }
    val bytes =
      if (url.startsWith("file://")) {
        File(url.removePrefix("file://")).inputStream().use { readBytesCapped(it) }
      } else {
        openFollowingRedirects(url).let { c ->
          try {
            if (c.responseCode !in 200..299) return null
            c.inputStream.use { readBytesCapped(it) }
          } finally {
            c.disconnect()
          }
        }
      }
    // A small copy is plenty for picking a colour.
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    var sample = 1
    while (bounds.outWidth / (sample * 2) >= 96) sample *= 2
    val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
    if (bitmap == null) {
      synchronized(cache) { cache.put(url, NO_COLOR) }
      return null
    }
    val palette = Palette.from(bitmap).generate()
    bitmap.recycle()
    val swatch = palette.darkVibrantSwatch ?: palette.vibrantSwatch ?: palette.darkMutedSwatch ?: palette.dominantSwatch
    val color = swatch?.rgb?.let { "#%06X".format(it and 0xFFFFFF) }
    synchronized(cache) { cache.put(url, color ?: NO_COLOR) }
    return color
  }
}
