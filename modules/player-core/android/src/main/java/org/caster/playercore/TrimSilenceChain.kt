@file:OptIn(UnstableApi::class)

package org.caster.playercore

import androidx.annotation.OptIn
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.AudioProcessorChain
import androidx.media3.common.audio.SonicAudioProcessor
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.audio.SilenceSkippingAudioProcessor
import java.nio.ByteBuffer

/**
 * The audio sink's processing chain: Media3's default (silence skipping, then Sonic for speed),
 * but with two silence levels instead of one. Keeping silence skipping in this slot, rather than
 * as an extra processor, lets ExoPlayer account for the skipped audio, so positions stay exact.
 *
 * The level is read whenever skip silence is switched on; [PlayerCore] re-toggles it to apply a
 * new level.
 */
class TrimSilenceChain : AudioProcessorChain {
  /** Media3's built-in level: trims pauses longer than 0.1 s down to a fifth, at most 2 s. */
  private val mild = SilenceSkippingAudioProcessor()

  /** Shorter pauses count as silence, and less of each pause is kept. */
  private val aggressive =
    SilenceSkippingAudioProcessor(
      /* minimumSilenceDurationUs = */ 60_000,
      /* silenceRetentionRatio = */ 0.08f,
      /* maxSilenceToKeepDurationUs = */ 250_000,
      /* minVolumeToKeepPercentageWhenMuting = */ 0,
      /* silenceThresholdLevel = */ 1536,
    )

  private val lock = Any()
  private var accumulatedMs = 0.0

  private inner class TrackedSilence(private val inner: SilenceSkippingAudioProcessor) : AudioProcessor {
    private var sampleRate = 0
    private var lastFrames = 0L

    private fun syncLocked() {
      val current = inner.skippedFrames
      val delta = if (current >= lastFrames) current - lastFrames else current
      lastFrames = current
      if (delta > 0 && sampleRate > 0) {
        accumulatedMs += delta * 1000.0 / sampleRate
      }
    }

    fun currentMsLocked(): Double {
      val current = inner.skippedFrames
      val delta = if (current >= lastFrames) current - lastFrames else current
      return if (delta > 0 && sampleRate > 0) delta * 1000.0 / sampleRate else 0.0
    }

    override fun configure(inputAudioFormat: AudioProcessor.AudioFormat): AudioProcessor.AudioFormat {
      synchronized(lock) { syncLocked() }
      val out = inner.configure(inputAudioFormat)
      synchronized(lock) {
        sampleRate =
          when {
            out.sampleRate > 0 -> out.sampleRate
            inputAudioFormat.sampleRate > 0 -> inputAudioFormat.sampleRate
            else -> sampleRate
          }
        lastFrames = inner.skippedFrames
      }
      return out
    }

    override fun isActive(): Boolean = inner.isActive()

    override fun queueInput(inputBuffer: ByteBuffer) = inner.queueInput(inputBuffer)

    override fun queueEndOfStream() = inner.queueEndOfStream()

    override fun getOutput(): ByteBuffer = inner.getOutput()

    override fun isEnded(): Boolean = inner.isEnded()

    override fun flush(streamMetadata: AudioProcessor.StreamMetadata) {
      synchronized(lock) { syncLocked() }
      inner.flush(streamMetadata)
      synchronized(lock) { lastFrames = inner.skippedFrames }
    }

    @Suppress("DEPRECATION")
    @Deprecated("Deprecated in Media3")
    override fun flush() {
      synchronized(lock) { syncLocked() }
      inner.flush()
      synchronized(lock) { lastFrames = inner.skippedFrames }
    }

    override fun reset() {
      synchronized(lock) { syncLocked() }
      inner.reset()
      synchronized(lock) {
        lastFrames = inner.skippedFrames
        sampleRate = 0
      }
    }
  }

  private val mildTracked = TrackedSilence(mild)
  private val aggressiveTracked = TrackedSilence(aggressive)
  private val sonic = SonicAudioProcessor()
  private val processors = arrayOf<AudioProcessor>(mildTracked, aggressiveTracked, sonic)

  @Volatile var aggressiveMode = false

  /** Cumulative milliseconds of silence skipped across resets and sample-rate changes. */
  val skippedSilenceMs: Double
    get() = synchronized(lock) { accumulatedMs + mildTracked.currentMsLocked() + aggressiveTracked.currentMsLocked() }

  override fun getAudioProcessors(): Array<AudioProcessor> = processors

  override fun applyPlaybackParameters(playbackParameters: PlaybackParameters): PlaybackParameters {
    sonic.setSpeed(playbackParameters.speed)
    sonic.setPitch(playbackParameters.pitch)
    return playbackParameters
  }

  override fun applySkipSilenceEnabled(skipSilenceEnabled: Boolean): Boolean {
    mild.setEnabled(skipSilenceEnabled && !aggressiveMode)
    aggressive.setEnabled(skipSilenceEnabled && aggressiveMode)
    return skipSilenceEnabled
  }

  override fun getMediaDuration(playoutDuration: Long): Long =
    if (sonic.isActive) sonic.getMediaDuration(playoutDuration) else playoutDuration

  override fun getSkippedOutputFrameCount(): Long = mild.skippedFrames + aggressive.skippedFrames
}
