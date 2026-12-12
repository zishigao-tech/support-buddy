package app.kidbuddy.desktop

import android.content.ClipData
import android.content.ComponentName
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ResolveInfo
import android.media.MediaScannerConnection
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.content.FileProvider
import java.io.File

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webView.addJavascriptInterface(AndroidImageBridge(), "KidBuddyAndroid")
  }

  private fun sanitizePngName(fileName: String): String {
    val base = fileName
      .trim()
      .replace(Regex("[\\\\/:*?\"<>|\\s]+"), "_")
      .trim('_')
      .ifEmpty { "SupportBuddy_${System.currentTimeMillis()}" }
    return if (base.lowercase().endsWith(".png")) base else "$base.png"
  }

  private fun querySendImageActivities(intent: Intent): List<ResolveInfo> {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      packageManager.queryIntentActivities(
        intent,
        PackageManager.ResolveInfoFlags.of(PackageManager.MATCH_DEFAULT_ONLY.toLong()),
      )
    } else {
      @Suppress("DEPRECATION")
      packageManager.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY)
    }
  }

  inner class AndroidImageBridge {
    @JavascriptInterface
    fun sharePng(base64Png: String, fileName: String, title: String): Boolean {
      return try {
        val bytes = Base64.decode(base64Png, Base64.DEFAULT)
        val safeName = sanitizePngName(fileName)
        val outFile = File(cacheDir, safeName)
        outFile.writeBytes(bytes)
        val uri = FileProvider.getUriForFile(
          this@MainActivity,
          "${packageName}.fileprovider",
          outFile,
        )
        // 用 image/*（而非仅 image/png）并用 ClipData.newUri，兼容联想 ZUI 等系统分享与微信 ShareImgUI
        val sendIntent = Intent(Intent.ACTION_SEND).apply {
          type = "image/*"
          putExtra(Intent.EXTRA_STREAM, uri)
          clipData = ClipData.newUri(contentResolver, safeName, uri)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        val targets = querySendImageActivities(sendIntent)
        for (ri in targets) {
          try {
            grantUriPermission(ri.activityInfo.packageName, uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
          } catch (_e: Exception) {
            // ignore individual grant errors
          }
        }
        val wechatTargets = targets.filter { it.activityInfo.packageName == "com.tencent.mm" }
        val wechatFriend =
          wechatTargets.firstOrNull { it.activityInfo.name.contains("ShareImgUI") }
            ?: wechatTargets.firstOrNull { !it.activityInfo.name.contains("TimeLine", ignoreCase = true) }
            ?: wechatTargets.firstOrNull()

        runOnUiThread {
          if (wechatFriend != null) {
            try {
              val direct = Intent(sendIntent).apply {
                component = ComponentName(wechatFriend.activityInfo.packageName, wechatFriend.activityInfo.name)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
              }
              grantUriPermission("com.tencent.mm", uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
              startActivity(direct)
              return@runOnUiThread
            } catch (_e: Exception) {
              // 微信直达失败时回退系统分享面板
            }
          }
          val chooser = Intent.createChooser(sendIntent, title.ifBlank { "分享长图" }).apply {
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
          }
          startActivity(chooser)
        }
        true
      } catch (e: Exception) {
        false
      }
    }

    @JavascriptInterface
    fun savePngToGallery(base64Png: String, fileName: String): Boolean {
      return try {
        val bytes = Base64.decode(base64Png, Base64.DEFAULT)
        val safeName = sanitizePngName(fileName)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, safeName)
            put(MediaStore.Images.Media.MIME_TYPE, "image/png")
            put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/SupportBuddy")
            put(MediaStore.Images.Media.IS_PENDING, 1)
          }
          val resolver = contentResolver
          val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: return false
          try {
            resolver.openOutputStream(uri)?.use { it.write(bytes) } ?: run {
              resolver.delete(uri, null, null)
              return false
            }
            val ready = ContentValues().apply {
              put(MediaStore.Images.Media.IS_PENDING, 0)
            }
            resolver.update(uri, ready, null, null)
            true
          } catch (e: Exception) {
            resolver.delete(uri, null, null)
            false
          }
        } else {
          val dir = getExternalFilesDir(Environment.DIRECTORY_PICTURES) ?: cacheDir
          if (!dir.exists()) dir.mkdirs()
          val outFile = File(dir, safeName)
          outFile.writeBytes(bytes)
          MediaScannerConnection.scanFile(
            this@MainActivity,
            arrayOf(outFile.absolutePath),
            arrayOf("image/png"),
            null,
          )
          true
        }
      } catch (e: Exception) {
        false
      }
    }
  }
}
