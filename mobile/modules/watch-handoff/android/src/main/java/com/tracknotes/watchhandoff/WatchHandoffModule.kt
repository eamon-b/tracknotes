package com.tracknotes.watchhandoff

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * "Open with" for a route file: ACTION_VIEW on a content:// URI with read
 * permission granted, which is what a file manager sends and the only intent
 * several watch makers' apps import from.
 *
 * Tracknotes has its own VIEW filter for GPX, so a bare implicit intent would
 * resolve to this app. With a package the intent is confined to it and Android
 * picks the activity; without one, Android's chooser is shown with this app's
 * own activities left out. Rejects with ERR_NO_HANDLER when no other app takes
 * the intent, and with another code for anything else; resolves once the
 * activity is started, which says nothing about what that app did.
 */
class WatchHandoffModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("WatchHandoff")

    AsyncFunction("viewFile") { uri: String, mimeType: String, packageName: String?, title: String? ->
      viewFile(uri, mimeType, packageName, title)
    }
  }

  private fun viewFile(uri: String, mimeType: String, packageName: String?, title: String?): Map<String, Boolean> {
    val activity = appContext.currentActivity
      ?: throw CodedException("ERR_NO_ACTIVITY", "Tracknotes is not on screen", null)
    val data = Uri.parse(uri)
    if (data.scheme != "content") {
      throw CodedException("ERR_NOT_CONTENT_URI", "Only a content:// URI can be handed to another app", null)
    }
    val view = Intent(Intent.ACTION_VIEW)
      .setDataAndType(data, mimeType)
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    view.clipData = ClipData.newRawUri(null, data)
    try {
      if (packageName != null) {
        activity.startActivity(view.setPackage(packageName))
        return mapOf("chooser" to false)
      }
      val packages = activity.packageManager
      val own = activity.packageName
      val others = packages.queryIntentActivities(view, PackageManager.MATCH_DEFAULT_ONLY)
        .count { it.activityInfo.packageName != own }
      if (others == 0) throw ActivityNotFoundException("No other app opens $mimeType")
      val ownActivities = packages.queryIntentActivities(Intent(view).setPackage(own), 0)
        .map { ComponentName(it.activityInfo.packageName, it.activityInfo.name) }
      // createChooser carries the URI grant over from the intent it wraps.
      activity.startActivity(
        Intent.createChooser(view, title)
          .putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, ownActivities.toTypedArray())
      )
      return mapOf("chooser" to true)
    } catch (e: ActivityNotFoundException) {
      throw CodedException("ERR_NO_HANDLER", e.message, e)
    } catch (e: SecurityException) {
      throw CodedException("ERR_NOT_ALLOWED", e.message, e)
    }
  }
}
