package expo.modules.vaultautofill

/**
 * Which fields of a form belong to a payment card. Pure, so the rules are testable without
 * an AssistStructure.
 *
 * A form counts as a card form only with a card-number field, or two different fields marked
 * cc-* (or with the matching autofill hint). Names and placeholders are only guessed at inside
 * such a form, and never for gift, loyalty or ID "cards".
 */
internal enum class CardRole { NUMBER, EXPIRY, EXP_MONTH, EXP_YEAR, CVC, HOLDER }

/** What the rules may look at for one editable field. */
internal data class CardNode(
  /** Android autofill hints. */
  val hints: List<String> = emptyList(),
  /** The HTML autocomplete attribute. */
  val autocomplete: String = "",
  /** Id entry, name, id, placeholder, hint and aria-label, as written (camelCase matters). */
  val names: List<String> = emptyList(),
  val isEmail: Boolean = false,
  val isPassword: Boolean = false,
)

internal object CardRules {
  private val HINT_ROLES = mapOf(
    "creditcardnumber" to CardRole.NUMBER,
    "creditcardsecuritycode" to CardRole.CVC,
    "creditcardexpirationdate" to CardRole.EXPIRY,
    "creditcardexpirationmonth" to CardRole.EXP_MONTH,
    "creditcardexpirationyear" to CardRole.EXP_YEAR,
  )

  private val TOKEN_ROLES = mapOf(
    "cc-number" to CardRole.NUMBER,
    "cc-csc" to CardRole.CVC,
    "cc-exp" to CardRole.EXPIRY,
    "cc-exp-month" to CardRole.EXP_MONTH,
    "cc-exp-year" to CardRole.EXP_YEAR,
    "cc-name" to CardRole.HOLDER,
  )

  /** An autocomplete value that says the field is something else: no guessing then. */
  private val OTHER_TOKENS = setOf(
    "username", "email", "tel", "tel-national", "one-time-code", "name", "given-name", "family-name",
    "postal-code", "street-address", "address-line1", "address-line2", "address-level1",
    "address-level2", "country", "country-name", "organization", "bday", "bday-day", "bday-month",
    "bday-year", "url", "nickname",
  )
  private val PASSWORD_TOKENS = setOf("current-password", "new-password")

  /** Things called "card" that aren't payment cards, and logins that mention one (squashed). */
  private val NOT_A_PAYMENT_CARD = Regex(
    "gift|loyalty|reward|member|library|voucher|coupon|promo|simcard|insurance|health|fidelity|" +
      "bonus|miles|points|idcard|identity|passport|clubcard|nectar|payback|bahncard|kunden|" +
      "geschenk|regalo|cadeau|otp|onetime|username|login|email|account",
  )

  private val NUMBER = Regex(
    "(card|\\bcc) ?(number|num|nbr|no)\\b|^(credit|debit) ?card$|kartennummer|" +
      "n(u|ú|ü)m[eé]ro (de )?(la )?(carte|tarjeta)|numero (di )?carta",
  )
  private val CVC = Regex("cvv|cvc|cvn|\\bcsc\\b|(card|cc) ?csc|card ?(verification|security)|prüfnummer|cryptogram")
  /** "Security code" also means a one-time code: only trusted next to an expiry field. */
  private val CVC_WEAK = Regex("security ?code|card ?code")
  private val HOLDER = Regex(
    "card ?holder|holder ?name|name (on|of) (the )?card|nameoncard|\\bcc ?name\\b|card ?name\\b|" +
      "karteninhaber|titulaire|titular",
  )
  private val EXPIRY = Regex(
    "expir|\\bexp\\b|exp ?(date|month|year|mm|yy)|(cc|card) ?exp\\b|valid ?(thru|through|until)|" +
      "\\bmm ?yy(yy)?\\b|g(ü|ue)ltig|ablauf|vencimiento|scadenza",
  )
  private val MONTH = Regex("month|(\\b|exp|cc|card)mm\\b|monat|\\bmois\\b|\\bmes\\b")
  private val YEAR = Regex("year|(\\b|exp|cc|card)yy(yy)?\\b|jahr|année|\\baño\\b")

  private val CAMEL = Regex("(\\p{Ll})(\\p{Lu})")
  private val SEPARATORS = Regex("[^\\p{L}\\p{N}]+")

  /** "cardNumber", "card_number" and "Card number" all read "card number". */
  private fun words(raw: String): String =
    raw.replace(CAMEL, "$1 $2").lowercase().replace(SEPARATORS, " ").trim()

  private fun tokens(autocomplete: String): List<String> =
    autocomplete.lowercase().split(Regex("\\s+")).filter { it.isNotEmpty() }

  /** The role the form states itself (autofill hint or autocomplete="cc-…"). */
  fun explicitRole(node: CardNode): CardRole? =
    node.hints.firstNotNullOfOrNull { HINT_ROLES[it.lowercase()] ?: TOKEN_ROLES[it.lowercase()] }
      ?: tokens(node.autocomplete).firstNotNullOfOrNull { TOKEN_ROLES[it] }

  /** The role suggested by the field's names, or null. [weakCvc] allows "security code". */
  fun guessRole(node: CardNode, weakCvc: Boolean = false): CardRole? {
    if (node.isEmail) return null
    val tokens = tokens(node.autocomplete)
    if (tokens.any { it in OTHER_TOKENS }) return null
    val names = node.names.map { words(it) }.filter { it.isNotEmpty() }
    if (names.any { NOT_A_PAYMENT_CARD.containsMatchIn(it.replace(" ", "")) }) return null
    fun any(regex: Regex) = names.any { regex.containsMatchIn(it) }

    // Security code fields are often password inputs, sometimes even "new-password".
    if (any(CVC) || (weakCvc && any(CVC_WEAK))) return CardRole.CVC
    if (node.isPassword || tokens.any { it in PASSWORD_TOKENS }) return null
    if (any(HOLDER)) return CardRole.HOLDER
    if (any(NUMBER)) return CardRole.NUMBER
    val monthOnly = names.any { it == "mm" }
    val yearOnly = names.any { it == "yy" || it == "yyyy" }
    if (!any(EXPIRY) && !monthOnly && !yearOnly) return null
    val month = monthOnly || any(MONTH)
    val year = yearOnly || any(YEAR)
    return when {
      month && !year -> CardRole.EXP_MONTH
      year && !month -> CardRole.EXP_YEAR
      else -> CardRole.EXPIRY
    }
  }

  /** Index into [nodes] -> role, empty when the nodes are not a card form. */
  fun form(nodes: List<CardNode>): Map<Int, CardRole> {
    val explicit = nodes.map { explicitRole(it) }
    val guessed = nodes.mapIndexed { i, node -> if (explicit[i] == null) guessRole(node) else null }
    val isCardForm = CardRole.NUMBER in explicit || CardRole.NUMBER in guessed ||
      explicit.filterNotNull().distinct().size >= 2
    if (!isCardForm) return emptyMap()
    val roles = LinkedHashMap<Int, CardRole>()
    nodes.indices.forEach { i -> (explicit[i] ?: guessed[i])?.let { roles[i] = it } }
    val hasExpiry = roles.values.any {
      it == CardRole.EXPIRY || it == CardRole.EXP_MONTH || it == CardRole.EXP_YEAR
    }
    if (hasExpiry) {
      nodes.indices.filter { it !in roles }.forEach { i ->
        if (guessRole(nodes[i], weakCvc = true) == CardRole.CVC) roles[i] = CardRole.CVC
      }
    }
    return roles
  }

  /**
   * The field the form's site is judged by: the card number, else the first card field. The page's
   * own one wins over any in a frame. When only frames of different sites have one, nothing says
   * which is the real payment form (an ad could sit above it), so there is none and nothing fills.
   */
  fun anchor(roles: Map<Int, CardRole>, domains: List<String?>, pageDomain: String?): Int? {
    val numbers = roles.entries.filter { it.value == CardRole.NUMBER }.map { it.key }
    val candidates = numbers.ifEmpty { roles.keys }.sorted()
    return candidates.firstOrNull { pageDomain != null && domains[it] == pageDomain }
      ?: candidates.firstOrNull()?.takeIf { candidates.map { i -> domains[i] }.distinct().size == 1 }
  }

  /**
   * The fields to fill: one per role, only from the card number's frame or the page itself, so
   * a third-party frame elsewhere on the page gets nothing. [domains] is indexed like the form.
   */
  fun inScope(roles: Map<Int, CardRole>, domains: List<String?>, pageDomain: String?): Map<Int, CardRole> {
    val anchor = anchor(roles, domains, pageDomain) ?: return emptyMap()
    val own = domains[anchor]
    return roles.entries
      .filter { domains[it.key] == own || (pageDomain != null && domains[it.key] == pageDomain) }
      .sortedWith(compareBy({ domains[it.key] != own }, { it.key }))
      .distinctBy { it.value }
      .associate { it.key to it.value }
  }
}
