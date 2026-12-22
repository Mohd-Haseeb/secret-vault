package expo.modules.systemcolors

import android.os.Build
import androidx.annotation.RequiresApi
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * The Material You tonal palettes Android 12+ derives from the wallpaper, as `#RRGGBB` strings,
 * each from lightest (0) to black (1000). Read-only; needs no permission.
 */
class SystemColorsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("SystemColors")

    // Synchronous on purpose: the first frame already has the right colours.
    Function("getTonalPalettes") {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) read() else null
    }
  }

  @RequiresApi(Build.VERSION_CODES.S)
  private fun read(): Map<String, List<String>>? {
    val context = appContext.reactContext ?: return null
    return palettes().mapValues { (_, ids) ->
      ids.map { String.format("#%06X", context.getColor(it) and 0xFFFFFF) }
    }
  }

  @RequiresApi(Build.VERSION_CODES.S)
  private fun palettes(): Map<String, IntArray> =
    mapOf(
      "accent1" to intArrayOf(
        android.R.color.system_accent1_0, android.R.color.system_accent1_10, android.R.color.system_accent1_50, android.R.color.system_accent1_100,
        android.R.color.system_accent1_200, android.R.color.system_accent1_300, android.R.color.system_accent1_400, android.R.color.system_accent1_500,
        android.R.color.system_accent1_600, android.R.color.system_accent1_700, android.R.color.system_accent1_800, android.R.color.system_accent1_900,
        android.R.color.system_accent1_1000,
      ),
      "accent2" to intArrayOf(
        android.R.color.system_accent2_0, android.R.color.system_accent2_10, android.R.color.system_accent2_50, android.R.color.system_accent2_100,
        android.R.color.system_accent2_200, android.R.color.system_accent2_300, android.R.color.system_accent2_400, android.R.color.system_accent2_500,
        android.R.color.system_accent2_600, android.R.color.system_accent2_700, android.R.color.system_accent2_800, android.R.color.system_accent2_900,
        android.R.color.system_accent2_1000,
      ),
      "accent3" to intArrayOf(
        android.R.color.system_accent3_0, android.R.color.system_accent3_10, android.R.color.system_accent3_50, android.R.color.system_accent3_100,
        android.R.color.system_accent3_200, android.R.color.system_accent3_300, android.R.color.system_accent3_400, android.R.color.system_accent3_500,
        android.R.color.system_accent3_600, android.R.color.system_accent3_700, android.R.color.system_accent3_800, android.R.color.system_accent3_900,
        android.R.color.system_accent3_1000,
      ),
      "neutral1" to intArrayOf(
        android.R.color.system_neutral1_0, android.R.color.system_neutral1_10, android.R.color.system_neutral1_50, android.R.color.system_neutral1_100,
        android.R.color.system_neutral1_200, android.R.color.system_neutral1_300, android.R.color.system_neutral1_400, android.R.color.system_neutral1_500,
        android.R.color.system_neutral1_600, android.R.color.system_neutral1_700, android.R.color.system_neutral1_800, android.R.color.system_neutral1_900,
        android.R.color.system_neutral1_1000,
      ),
      "neutral2" to intArrayOf(
        android.R.color.system_neutral2_0, android.R.color.system_neutral2_10, android.R.color.system_neutral2_50, android.R.color.system_neutral2_100,
        android.R.color.system_neutral2_200, android.R.color.system_neutral2_300, android.R.color.system_neutral2_400, android.R.color.system_neutral2_500,
        android.R.color.system_neutral2_600, android.R.color.system_neutral2_700, android.R.color.system_neutral2_800, android.R.color.system_neutral2_900,
        android.R.color.system_neutral2_1000,
      ),
    )
}
