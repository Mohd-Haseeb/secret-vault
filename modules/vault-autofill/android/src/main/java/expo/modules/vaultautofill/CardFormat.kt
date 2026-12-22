package expo.modules.vaultautofill

/**
 * Card expiry dates as forms want them, and the short description shown in suggestions. Pure.
 * The formats follow the Chrome extension's extension/src/fill/fillCard.ts.
 */
internal object CardFormat {
  data class Expiry(val month: Int, val year: Int)

  /** `MM/YY` or `MM/YYYY`, as the app's expiry field takes it (src/vault/expiry.ts). */
  fun parseExpiry(raw: String): Expiry? {
    val match = Regex("^(\\d{1,2})\\s*[/-]\\s*(\\d{2}|\\d{4})$").find(raw.trim()) ?: return null
    val month = match.groupValues[1].toInt()
    val text = match.groupValues[2]
    val year = if (text.length == 2) 2000 + text.toInt() else text.toInt()
    return if (month in 1..12 && year in 1900..2200) Expiry(month, year) else null
  }

  /** A card is good until the end of its expiry month. */
  fun isExpired(expiry: Expiry, nowYear: Int, nowMonth: Int): Boolean =
    expiry.year < nowYear || (expiry.year == nowYear && expiry.month < nowMonth)

  /** The number as forms take it: no spaces or dashes. */
  fun number(raw: String): String = raw.filter { !it.isWhitespace() && it != '-' }

  fun lastFour(raw: String): String = number(raw).takeLast(4)

  /** "•••• 1234 · 08/27", "… · Expired 08/24". Never the full number. */
  fun describe(last4: String, rawExpiry: String, nowYear: Int, nowMonth: Int): String {
    val card = "•••• $last4"
    val expiry = parseExpiry(rawExpiry) ?: return card
    val date = "${two(expiry.month)}/${two(expiry.year % 100)}"
    return "$card · ${if (isExpired(expiry, nowYear, nowMonth)) "Expired $date" else date}"
  }

  private fun two(value: Int) = value.toString().padStart(2, '0')

  /** One field for both: MM/YY unless the placeholder or length says otherwise. */
  fun expiryText(expiry: Expiry, maxLength: Int, hint: String, htmlType: String): String {
    val month = two(expiry.month)
    val long = expiry.year.toString()
    val short = two(expiry.year % 100)
    if (htmlType == "month") return "$long-$month"
    val h = hint.lowercase()
    val pattern = Regex("mm(\\s*[/.-]?\\s*)(yyyy|jjjj|aaaa|yy|jj|aa)").find(h)
    val fourDigits = Regex("yyyy|jjjj|aaaa").containsMatchIn(h)
    val separator = pattern?.groupValues?.get(1)
      ?: if (" / " in h || (maxLength == 7 && !fourDigits)) " / " else if (maxLength == 4) "" else "/"
    val wantsLong = when {
      pattern != null -> pattern.groupValues[2].length == 4
      else -> fourDigits || (maxLength >= 7 && separator != " / ")
    }
    val text = "$month$separator${if (wantsLong) long else short}"
    if (maxLength <= 0 || text.length <= maxLength) return text
    // Too long for the field: drop to what fits.
    return listOf("$month/$short", "$month$short").firstOrNull { it.length <= maxLength } ?: "$month$short"
  }

  fun monthText(expiry: Expiry, maxLength: Int): String =
    if (maxLength == 1) expiry.month.toString() else two(expiry.month)

  fun yearText(expiry: Expiry, maxLength: Int, hint: String): String {
    val h = hint.lowercase()
    val short = maxLength in 1..3 ||
      (Regex("\\b(yy|jj|aa)\\b").containsMatchIn(h) && !Regex("yyyy|jjjj|aaaa").containsMatchIn(h))
    return if (short) two(expiry.year % 100) else expiry.year.toString()
  }

  private val MONTHS = listOf("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")

  /** Position of [month] in a drop-down's option texts ("8", "08 - August", "Aug"), or -1. */
  fun monthOption(options: List<String>, month: Int): Int {
    val texts = options.map { it.trim().lowercase() }
    val found = texts.indexOfFirst {
      Regex("^0*(\\d{1,2})(?!\\d)").find(it)?.groupValues?.get(1)?.toInt() == month ||
        it.startsWith(MONTHS[month - 1])
    }
    if (found >= 0) return found
    // Month names in another language: twelve options, or thirteen with a placeholder first.
    if (texts.any { text -> text.any { it.isDigit() } }) return -1
    return when (texts.size) {
      12 -> month - 1
      13 -> month
      else -> -1
    }
  }

  fun yearOption(options: List<String>, year: Int): Int {
    val texts = options.map { it.trim() }
    val long = year.toString()
    val short = two(year % 100)
    val exact = texts.indexOfFirst { it == long || it == short }
    return if (exact >= 0) exact else texts.indexOfFirst { long in it }
  }
}
