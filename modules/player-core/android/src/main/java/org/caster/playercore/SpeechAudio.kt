package org.caster.playercore

import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.os.Build
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Turns a downloaded episode (MP3, M4A…) into the 16 kHz mono 16-bit WAV that whisper.cpp
 * reads (and, at a lower rate, what audio fingerprints are made from). Decodes with Android's
 * MediaCodec, mixes to mono and resamples on the way, so an hour-long episode never sits in
 * memory.
 */
internal object SpeechAudio {
  const val RATE = 16_000
  @Volatile var cancelled = false

  fun decodeToWav(source: String, out: File, onProgress: (Double) -> Unit) {
    cancelled = false
    val file = RandomAccessFile(out, "rw")
    file.setLength(0)
    file.write(ByteArray(44)) // header, filled in at the end
    var written = 0L
    val outBuffer = ByteBuffer.allocate(64 * 1024).order(ByteOrder.LITTLE_ENDIAN)
    fun flushOut() {
      file.write(outBuffer.array(), 0, outBuffer.position())
      written += outBuffer.position()
      outBuffer.clear()
    }
    try {
      decodeMono(source, RATE, onProgress, checkCancelled = { cancelled }) { value ->
        outBuffer.putShort(value.toInt().coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt()).toShort())
        if (outBuffer.remaining() < 2) flushOut()
      }
      flushOut()
      writeHeader(file, written)
    } finally {
      file.close()
    }
  }

  /**
   * Decodes any audio file Android can play to mono samples at [rate], handing each one to
   * [sample] as it goes (an hour-long episode never sits in memory).
   */
  inline fun decodeMono(
    source: String,
    rate: Int,
    onProgress: (Double) -> Unit,
    checkCancelled: () -> Boolean = { false },
    sample: (Float) -> Unit,
  ) {
    val extractor = MediaExtractor()
    var codec: MediaCodec? = null
    try {
      extractor.setDataSource(source.removePrefix("file://"))
      val track = (0 until extractor.trackCount).firstOrNull {
        extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
      } ?: throw IOException("No audio track")
      extractor.selectTrack(track)
      val format = extractor.getTrackFormat(track)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
        format.setInteger(MediaFormat.KEY_PCM_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
      }
      val durationUs = if (format.containsKey(MediaFormat.KEY_DURATION)) format.getLong(MediaFormat.KEY_DURATION) else 0L
      val mime = format.getString(MediaFormat.KEY_MIME) ?: throw IOException("Missing audio mime")
      val decoder = MediaCodec.createDecoderByType(mime)
      codec = decoder
      decoder.configure(format, null, null, 0)
      decoder.start()

      var channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
      var inRate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
      var pcmEncoding =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && format.containsKey(MediaFormat.KEY_PCM_ENCODING)) {
          format.getInteger(MediaFormat.KEY_PCM_ENCODING)
        } else {
          AudioFormat.ENCODING_PCM_16BIT
        }
      // Resampling state: position in input frames of the next output sample.
      var nextOut = 0.0
      var inIndex = 0L
      var previous = 0f
      val info = MediaCodec.BufferInfo()
      var inputDone = false
      var outputDone = false
      var lastProgress = -1

      while (!outputDone) {
        if (checkCancelled()) throw IOException("Speech decoding cancelled")
        if (!inputDone) {
          val i = decoder.dequeueInputBuffer(10_000)
          if (i >= 0) {
            val buffer = decoder.getInputBuffer(i)!!
            val size = extractor.readSampleData(buffer, 0)
            if (size < 0) {
              decoder.queueInputBuffer(i, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
              inputDone = true
            } else {
              decoder.queueInputBuffer(i, 0, size, extractor.sampleTime, 0)
              extractor.advance()
            }
          }
        }
        val o = decoder.dequeueOutputBuffer(info, 10_000)
        when {
          o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
            val outFmt = decoder.outputFormat
            channels = outFmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
            inRate = outFmt.getInteger(MediaFormat.KEY_SAMPLE_RATE)
            pcmEncoding =
              if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && outFmt.containsKey(MediaFormat.KEY_PCM_ENCODING)) {
                outFmt.getInteger(MediaFormat.KEY_PCM_ENCODING)
              } else {
                AudioFormat.ENCODING_PCM_16BIT
              }
          }
          o >= 0 -> {
            if (info.size > 0) {
              val outBuf = decoder.getOutputBuffer(o)!!
              val slice = outBuf.duplicate()
              slice.position(info.offset)
              slice.limit(info.offset + info.size)
              slice.order(ByteOrder.LITTLE_ENDIAN)
              val step = inRate.toDouble() / rate
              val isFloat =
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && pcmEncoding == AudioFormat.ENCODING_PCM_FLOAT
              val floats = if (isFloat) slice.asFloatBuffer() else null
              val shorts = if (!isFloat) slice.asShortBuffer() else null
              while ((floats?.remaining() ?: shorts!!.remaining()) >= channels) {
                var sum = 0f
                if (floats != null) {
                  repeat(channels) { sum += floats.get() * 32767f }
                } else {
                  repeat(channels) { sum += shorts!!.get() }
                }
                val value = sum / channels
                // Linear interpolation between this input frame and the previous one.
                while (nextOut <= inIndex) {
                  val t = (nextOut - (inIndex - 1)).toFloat().coerceIn(0f, 1f)
                  sample(previous + (value - previous) * t)
                  nextOut += step
                }
                previous = value
                inIndex++
              }
            }
            decoder.releaseOutputBuffer(o, false)
            if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outputDone = true
            if (durationUs > 0) {
              val p = ((info.presentationTimeUs * 100) / durationUs).toInt()
              if (p != lastProgress) {
                lastProgress = p
                onProgress(p / 100.0)
              }
            }
          }
        }
      }
    } finally {
      runCatching { codec?.stop() }
      runCatching { codec?.release() }
      runCatching { extractor.release() }
    }
  }

  private fun writeHeader(file: RandomAccessFile, dataBytes: Long) {
    val h = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
    h.put("RIFF".toByteArray()).putInt((36 + dataBytes).toInt()).put("WAVE".toByteArray())
    h.put("fmt ".toByteArray()).putInt(16).putShort(1).putShort(1).putInt(RATE).putInt(RATE * 2).putShort(2).putShort(16)
    h.put("data".toByteArray()).putInt(dataBytes.toInt())
    file.seek(0)
    file.write(h.array())
  }
}
