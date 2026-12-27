package com.ludyn.android

// The scanner: the back camera's preview through Android's own Camera2, and ZXing reading QR codes from
// the frames (com.google.zxing:core only: no CameraX, no ML Kit). Nothing is saved: each frame's brightness is copied,
// read and dropped. The first code read is sent once ("onCode"); JavaScript decides whether it is a LUDYN pairing code
// and, when it is not, sets `active` again to go on looking.

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.ImageFormat
import android.graphics.Matrix
import android.graphics.RectF
import android.graphics.SurfaceTexture
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.hardware.camera2.params.OutputConfiguration
import android.hardware.camera2.params.SessionConfiguration
import android.media.ImageReader
import android.os.Handler
import android.os.HandlerThread
import android.util.Size
import android.view.Surface
import android.view.TextureView
import android.view.WindowManager
import androidx.core.content.ContextCompat
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.NotFoundException
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.util.concurrent.Executor
import java.util.concurrent.atomic.AtomicBoolean

class QrScannerView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onCode by EventDispatcher()
  /** The camera could not be opened (no permission, no back camera, or Android said no). */
  private val onTrouble by EventDispatcher()

  private val preview = TextureView(context)
  private var thread: HandlerThread? = null
  private var handler: Handler? = null
  private var camera: CameraDevice? = null
  private var session: CameraCaptureSession? = null
  private var reader: ImageReader? = null
  private var size: Size? = null
  private var sensorTurn = 90
  private val reading = AtomicBoolean(false)
  /** Looking for a code; off once one is sent, until JavaScript sets it again. */
  @Volatile private var looking = true
  private val qr = QRCodeReader()
  private val hints = mapOf(DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE), DecodeHintType.TRY_HARDER to true)

  init {
    addView(preview, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    preview.surfaceTextureListener = object : TextureView.SurfaceTextureListener {
      override fun onSurfaceTextureAvailable(texture: SurfaceTexture, width: Int, height: Int) = start()
      override fun onSurfaceTextureSizeChanged(texture: SurfaceTexture, width: Int, height: Int) = fit()
      override fun onSurfaceTextureDestroyed(texture: SurfaceTexture): Boolean {
        stop()
        return true
      }
      override fun onSurfaceTextureUpdated(texture: SurfaceTexture) = Unit
    }
  }

  fun setActive(active: Boolean) {
    looking = active
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    preview.layout(0, 0, r - l, b - t)
    fit()
  }

  override fun onDetachedFromWindow() {
    stop()
    super.onDetachedFromWindow()
  }

  @SuppressLint("MissingPermission")
  private fun start() {
    if (camera != null) return
    if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) return trouble("no_permission")
    val manager = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager
    val id = manager.cameraIdList.firstOrNull { manager.getCameraCharacteristics(it).get(CameraCharacteristics.LENS_FACING) == CameraCharacteristics.LENS_FACING_BACK }
      ?: return trouble("no_camera")
    val traits = manager.getCameraCharacteristics(id)
    sensorTurn = traits.get(CameraCharacteristics.SENSOR_ORIENTATION) ?: 90
    val sizes = traits.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)?.getOutputSizes(ImageFormat.YUV_420_888) ?: return trouble("no_camera")
    // About 720p: enough for a QR code on a screen, light enough to read every frame or two.
    val chosen = sizes.filter { it.width <= 1920 && it.height <= 1080 }.minByOrNull { Math.abs(it.width * it.height - 1280 * 720) } ?: sizes.last()
    size = chosen
    val worker = HandlerThread("ludyn-scanner").also { it.start() }
    thread = worker
    handler = Handler(worker.looper)
    reader = ImageReader.newInstance(chosen.width, chosen.height, ImageFormat.YUV_420_888, 2).also { it.setOnImageAvailableListener({ r -> read(r) }, handler) }
    fit()
    try {
      manager.openCamera(id, object : CameraDevice.StateCallback() {
        override fun onOpened(device: CameraDevice) {
          camera = device
          begin(device)
        }
        override fun onDisconnected(device: CameraDevice) {
          device.close()
          camera = null
        }
        override fun onError(device: CameraDevice, error: Int) {
          device.close()
          camera = null
          trouble("camera_error")
        }
      }, handler)
    } catch (e: Exception) {
      trouble("camera_error")
    }
  }

  private fun begin(device: CameraDevice) {
    val texture = preview.surfaceTexture ?: return
    val chosen = size ?: return
    val imageReader = reader ?: return
    texture.setDefaultBufferSize(chosen.width, chosen.height)
    val shown = Surface(texture)
    val run = handler ?: return
    val onThread = Executor { run.post(it) }
    val outputs = listOf(OutputConfiguration(shown), OutputConfiguration(imageReader.surface))
    device.createCaptureSession(SessionConfiguration(SessionConfiguration.SESSION_REGULAR, outputs, onThread, object : CameraCaptureSession.StateCallback() {
      override fun onConfigured(s: CameraCaptureSession) {
        session = s
        val request = device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW).apply {
          addTarget(shown)
          addTarget(imageReader.surface)
          set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE)
        }
        try {
          s.setRepeatingRequest(request.build(), null, run)
        } catch (e: Exception) {
          trouble("camera_error")
        }
      }
      override fun onConfigureFailed(s: CameraCaptureSession) = trouble("camera_error")
    }))
  }

  /** One frame: its brightness (the Y plane) into ZXing; a frame that comes while the last is being read is dropped. */
  private fun read(r: ImageReader) {
    val image = r.acquireLatestImage() ?: return
    if (!looking || !reading.compareAndSet(false, true)) {
      image.close()
      return
    }
    try {
      val plane = image.planes[0]
      val width = image.width
      val height = image.height
      val bytes = ByteArray(width * height)
      val buffer = plane.buffer
      val stride = plane.rowStride
      for (row in 0 until height) {
        buffer.position(row * stride)
        buffer.get(bytes, row * width, width)
      }
      image.close()
      val bitmap = BinaryBitmap(HybridBinarizer(PlanarYUVLuminanceSource(bytes, width, height, 0, 0, width, height, false)))
      val text = try {
        qr.decode(bitmap, hints).text
      } catch (e: NotFoundException) {
        null
      } catch (e: ReaderException) {
        null
      } finally {
        qr.reset()
      }
      if (text != null && looking) {
        looking = false
        post { onCode(mapOf("text" to text)) }
      }
    } catch (e: IllegalStateException) {
      image.close()
    } finally {
      reading.set(false)
    }
  }

  /** The preview fills the view without stretching: the frame turned to the screen, scaled to cover, centred. */
  private fun fit() {
    val chosen = size ?: return
    val w = preview.width.toFloat()
    val h = preview.height.toFloat()
    if (w == 0f || h == 0f) return
    @Suppress("DEPRECATION")
    val rotation = (context.getSystemService(Context.WINDOW_SERVICE) as WindowManager).defaultDisplay.rotation
    val screenTurn = when (rotation) {
      Surface.ROTATION_90 -> 90
      Surface.ROTATION_180 -> 180
      Surface.ROTATION_270 -> 270
      else -> 0
    }
    val turn = (sensorTurn - screenTurn + 360) % 360
    val sideways = turn == 90 || turn == 270
    val frameW = if (sideways) chosen.height.toFloat() else chosen.width.toFloat()
    val frameH = if (sideways) chosen.width.toFloat() else chosen.height.toFloat()
    val matrix = Matrix()
    val view = RectF(0f, 0f, w, h)
    if (screenTurn == 90 || screenTurn == 270) {
      // TextureView draws the frame as if the screen were upright: turn it back, then cover.
      val buffer = RectF(0f, 0f, chosen.height.toFloat(), chosen.width.toFloat())
      buffer.offset(view.centerX() - buffer.centerX(), view.centerY() - buffer.centerY())
      matrix.setRectToRect(view, buffer, Matrix.ScaleToFit.FILL)
      val scale = Math.max(h / chosen.height, w / chosen.width)
      matrix.postScale(scale, scale, view.centerX(), view.centerY())
      matrix.postRotate((90 * (if (screenTurn == 90) -1 else 1)).toFloat(), view.centerX(), view.centerY())
    } else {
      val scale = Math.max(w / frameW, h / frameH)
      matrix.setScale(scale * frameW / w, scale * frameH / h, view.centerX(), view.centerY())
    }
    preview.setTransform(matrix)
  }

  private fun trouble(why: String) {
    post { onTrouble(mapOf("why" to why)) }
  }

  private fun stop() {
    try {
      session?.close()
    } catch (e: Exception) {
    }
    session = null
    camera?.close()
    camera = null
    reader?.close()
    reader = null
    thread?.quitSafely()
    thread = null
    handler = null
  }
}
