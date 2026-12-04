package expo.modules.vaultautofill

import android.os.Build
import android.service.autofill.Dataset
import android.service.autofill.Field
import android.service.autofill.InlinePresentation
import android.service.autofill.Presentations
import android.view.autofill.AutofillId
import android.view.autofill.AutofillValue
import android.widget.RemoteViews

/**
 * Dataset fields through the Field/Presentations API on Android 13+, falling back to the
 * setValue overloads (deprecated in API 33) below that. Same per-field behaviour either way.
 */
internal object DatasetFields {
  /** A field filled with [value] (an authentication result dataset). */
  @Suppress("DEPRECATION")
  fun setValue(b: Dataset.Builder, id: AutofillId, value: AutofillValue) {
    if (Build.VERSION.SDK_INT >= 33) {
      b.setField(id, Field.Builder().setValue(value).build())
    } else {
      b.setValue(id, value)
    }
  }

  /** A value-less field (the dataset needs authentication) shown with [menu] and, when set, [inline]. */
  @Suppress("DEPRECATION")
  fun setPresentation(b: Dataset.Builder, id: AutofillId, menu: RemoteViews, inline: InlinePresentation?) {
    if (Build.VERSION.SDK_INT >= 33) {
      val p = Presentations.Builder().setMenuPresentation(menu)
      inline?.let { p.setInlinePresentation(it) }
      b.setField(id, Field.Builder().setPresentations(p.build()).build())
    } else if (Build.VERSION.SDK_INT >= 30 && inline != null) {
      b.setValue(id, null, menu, inline)
    } else {
      b.setValue(id, null, menu)
    }
  }
}
