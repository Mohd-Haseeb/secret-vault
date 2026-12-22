package expo.modules.vaultautofill

import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.autofill.AutofillId
import android.view.autofill.AutofillValue
import androidx.annotation.RequiresApi
import androidx.core.os.BundleCompat
import java.util.Calendar

/** One card field on screen, with what is needed to put the right text into it. */
internal class CardTargetField(
  val id: AutofillId,
  val role: CardRole,
  /** View.AUTOFILL_TYPE_TEXT, _LIST (drop-down) or _DATE. */
  val type: Int,
  val maxLength: Int,
  /** Placeholder and label, lowercase: they often spell the expected format. */
  val hint: String,
  val htmlType: String,
  val options: List<String>,
)

/** The card fields of a request. */
internal class ParsedCard(
  val fields: List<CardTargetField>,
  /** Domain of the frame holding the card number, as Android reports it; null in a native app. */
  val webDomain: String?,
  /** Domain of the page itself. */
  val pageDomain: String?,
  /** The number's frame or the page is plain http. */
  val insecure: Boolean,
)

/** Card targets as intent extras (no card data: only where and in what shape to fill). */
@RequiresApi(Build.VERSION_CODES.O)
internal object CardTargets {
  fun toBundle(field: CardTargetField) = Bundle().apply {
    putParcelable("id", field.id)
    putString("role", field.role.name)
    putInt("type", field.type)
    putInt("max", field.maxLength)
    putString("hint", field.hint)
    putString("html", field.htmlType)
    putStringArray("options", field.options.toTypedArray())
  }

  fun fromBundle(b: Bundle): CardTargetField? {
    val id = BundleCompat.getParcelable(b, "id", AutofillId::class.java) ?: return null
    val role = CardRole.values().firstOrNull { it.name == b.getString("role") } ?: return null
    return CardTargetField(
      id, role, b.getInt("type"), b.getInt("max"), b.getString("hint").orEmpty(),
      b.getString("html").orEmpty(), b.getStringArray("options")?.toList() ?: emptyList(),
    )
  }

  /** Whether the card has anything for this field, judged without its number or code. */
  fun canFill(field: CardTargetField, card: CardMeta): Boolean = when (field.role) {
    CardRole.NUMBER -> field.type == View.AUTOFILL_TYPE_TEXT
    CardRole.CVC -> card.hasCvv && field.type == View.AUTOFILL_TYPE_TEXT
    CardRole.HOLDER -> card.holder.isNotEmpty() && field.type == View.AUTOFILL_TYPE_TEXT
    CardRole.EXPIRY, CardRole.EXP_MONTH, CardRole.EXP_YEAR -> CardFormat.parseExpiry(card.expiry) != null
  }

  /** The value for [field], or null when the card has none that fits it. */
  fun value(field: CardTargetField, card: CardMeta, secret: CardSecret): AutofillValue? {
    val expiry = CardFormat.parseExpiry(card.expiry)
    val isList = field.type == View.AUTOFILL_TYPE_LIST
    fun text(value: String?): AutofillValue? =
      if (field.type != View.AUTOFILL_TYPE_TEXT || value.isNullOrEmpty()) null
      else AutofillValue.forText(value)
    fun option(index: Int): AutofillValue? = if (index < 0) null else AutofillValue.forList(index)
    return when (field.role) {
      CardRole.NUMBER -> text(String(secret.number))
      CardRole.CVC -> text(secret.cvv?.let { String(it) })
      CardRole.HOLDER -> text(card.holder)
      CardRole.EXP_MONTH -> expiry?.let {
        if (isList) option(CardFormat.monthOption(field.options, it.month))
        else text(CardFormat.monthText(it, field.maxLength))
      }
      CardRole.EXP_YEAR -> expiry?.let {
        if (isList) option(CardFormat.yearOption(field.options, it.year))
        else text(CardFormat.yearText(it, field.maxLength, field.hint))
      }
      CardRole.EXPIRY -> expiry?.let {
        if (field.type == View.AUTOFILL_TYPE_DATE) {
          val day = Calendar.getInstance().apply {
            clear()
            set(it.year, it.month - 1, 1, 12, 0)
          }
          AutofillValue.forDate(day.timeInMillis)
        } else {
          text(CardFormat.expiryText(it, field.maxLength, field.hint, field.htmlType))
        }
      }
    }
  }
}
