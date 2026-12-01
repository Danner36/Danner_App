package expo.modules.dannerwebviewstartscript

import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Registers a script that Android WebView runs before any of a page's own scripts, in every
// document of the given origins, for the life of that WebView. react-native-webview's
// before-content injection runs from onPageStarted instead, which can come after page
// scripts have already started.
class DannerWebViewStartScriptModule : Module() {
  private val handlers = mutableMapOf<Int, ScriptHandler>()

  override fun definition() = ModuleDefinition {
    Name("DannerWebViewStartScript")

    AsyncFunction("addStartScript") { viewTag: Int, script: String, origins: List<String> ->
      if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
        return@AsyncFunction false
      }
      val root = appContext.findView<View>(viewTag) ?: return@AsyncFunction false
      val webView = findWebView(root) ?: return@AsyncFunction false
      handlers.remove(viewTag)?.remove()
      handlers[viewTag] = WebViewCompat.addDocumentStartJavaScript(webView, script, origins.toSet())
      true
    }.runOnQueue(Queues.MAIN)

    // Clears the WebView's own keep-screen-on, which its media wake lock can leave set after
    // the video it was for has gone.
    AsyncFunction("releaseScreen") { viewTag: Int ->
      val root = appContext.findView<View>(viewTag) ?: return@AsyncFunction false
      val webView = findWebView(root) ?: return@AsyncFunction false
      webView.keepScreenOn = false
      true
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("removeStartScript") { viewTag: Int ->
      handlers.remove(viewTag)?.remove()
      true
    }.runOnQueue(Queues.MAIN)
  }

  private fun findWebView(view: View): WebView? {
    if (view is WebView) {
      return view
    }
    if (view is ViewGroup) {
      for (index in 0 until view.childCount) {
        findWebView(view.getChildAt(index))?.let { return it }
      }
    }
    return null
  }
}
