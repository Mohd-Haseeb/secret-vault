package expo.modules.vaultautofill

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CardRulesTest {
  private fun field(vararg names: String, autocomplete: String = "", email: Boolean = false, password: Boolean = false) =
    CardNode(autocomplete = autocomplete, names = names.toList(), isEmail = email, isPassword = password)

  private fun hinted(hint: String) = CardNode(hints = listOf(hint))

  private fun roles(vararg nodes: CardNode) = CardRules.form(nodes.toList())

  @Test
  fun autocompleteTokensMakeACardForm() {
    assertEquals(
      mapOf(
        0 to CardRole.HOLDER, 1 to CardRole.NUMBER, 2 to CardRole.EXP_MONTH,
        3 to CardRole.EXP_YEAR, 4 to CardRole.CVC,
      ),
      roles(
        field(autocomplete = "cc-name"), field(autocomplete = "section-pay billing cc-number"),
        field(autocomplete = "cc-exp-month"), field(autocomplete = "cc-exp-year"),
        field(autocomplete = "cc-csc"),
      ),
    )
  }

  @Test
  fun androidHintsAreRead() {
    assertEquals(
      mapOf(0 to CardRole.NUMBER, 1 to CardRole.EXPIRY, 2 to CardRole.CVC),
      roles(hinted("creditCardNumber"), hinted("creditCardExpirationDate"), hinted("creditCardSecurityCode")),
    )
    assertEquals(
      mapOf(0 to CardRole.EXP_MONTH, 1 to CardRole.EXP_YEAR),
      roles(hinted("creditCardExpirationMonth"), hinted("creditCardExpirationYear")),
    )
  }

  @Test
  fun namesAndPlaceholdersAreGuessedBesideACardNumber() {
    assertEquals(
      mapOf(0 to CardRole.NUMBER, 1 to CardRole.EXPIRY, 2 to CardRole.CVC, 3 to CardRole.HOLDER),
      roles(
        field("cardNumber"), field("MM / YY"), field("cvv", password = true), field("Name on card"),
      ),
    )
    assertEquals(
      mapOf(0 to CardRole.NUMBER, 1 to CardRole.EXP_MONTH, 2 to CardRole.EXP_YEAR, 3 to CardRole.CVC),
      roles(field("cc_number"), field("exp_month"), field("card-expiry-year"), field("Security code")),
    )
    assertEquals(mapOf(0 to CardRole.NUMBER), roles(field("Kartennummer")))
    assertEquals(mapOf(0 to CardRole.NUMBER), roles(field("Numéro de carte")))
  }

  @Test
  fun aFormNeedsANumberOrTwoMarkedFields() {
    assertTrue(roles(field(autocomplete = "cc-exp")).isEmpty())
    assertTrue(roles(field("cvv"), field("expiry"), field("Name on card")).isEmpty())
    assertEquals(2, roles(field(autocomplete = "cc-exp"), field(autocomplete = "cc-csc")).size)
  }

  @Test
  fun loginAndOneTimeCodeFormsAreNotCards() {
    assertTrue(roles(field("email", email = true), field("password", password = true)).isEmpty())
    assertTrue(roles(field("username"), field("pin", password = true)).isEmpty())
    assertTrue(roles(field("Security code", autocomplete = "one-time-code")).isEmpty())
    assertTrue(roles(field("otp"), field("Verification code")).isEmpty())
    assertTrue(roles(field("Card number or username"), field("password", password = true)).isEmpty())
    assertTrue(roles(field("accountNumber"), field("accnum")).isEmpty())
  }

  @Test
  fun giftLoyaltyAndIdCardsAreNotPaymentCards() {
    listOf(
      "giftCardNumber", "gift_card_number", "Loyalty card number", "Clubcard number", "membershipCardNumber",
      "Library card number", "ID card number", "Health card number", "Payback Kartennummer",
    ).forEach { assertTrue(it, roles(field(it), field("pin")).isEmpty()) }
  }

  @Test
  fun securityCodeAloneNeedsAnExpiryBesideIt() {
    assertEquals(mapOf(0 to CardRole.NUMBER), roles(field("card number"), field("security code")))
    assertEquals(
      mapOf(0 to CardRole.NUMBER, 1 to CardRole.EXPIRY, 2 to CardRole.CVC),
      roles(field("card number"), field("expiry date"), field("security code")),
    )
  }

  @Test
  fun onlyTheNumbersFrameAndThePageAreFilled() {
    val all = mapOf(0 to CardRole.HOLDER, 1 to CardRole.NUMBER, 2 to CardRole.CVC, 3 to CardRole.CVC)
    val domains = listOf("shop.example", "pay.example", "ads.example", "pay.example")
    assertEquals(
      mapOf(0 to CardRole.HOLDER, 1 to CardRole.NUMBER, 3 to CardRole.CVC),
      CardRules.inScope(all, domains, "shop.example"),
    )
    assertEquals(1, CardRules.anchor(all, domains, "shop.example"))
  }

  @Test
  fun aFrameAboveThePagesOwnCardNumberGetsNothing() {
    val all = mapOf(
      0 to CardRole.NUMBER, 1 to CardRole.CVC, 2 to CardRole.NUMBER, 3 to CardRole.EXPIRY, 4 to CardRole.CVC,
    )
    val domains = listOf("ads.example", "ads.example", "shop.example", "shop.example", "shop.example")
    assertEquals(
      mapOf(2 to CardRole.NUMBER, 3 to CardRole.EXPIRY, 4 to CardRole.CVC),
      CardRules.inScope(all, domains, "shop.example"),
    )
  }

  @Test
  fun numbersInFramesOfDifferentSitesFillNothing() {
    val all = mapOf(0 to CardRole.NUMBER, 1 to CardRole.HOLDER, 2 to CardRole.NUMBER)
    val domains = listOf("ads.example", "shop.example", "pay.example")
    assertTrue(CardRules.inScope(all, domains, "shop.example").isEmpty())
    assertEquals(null, CardRules.anchor(all, domains, "shop.example"))
  }

  @Test
  fun nativeAppFieldsWithoutADomainStillFill() {
    val all = mapOf(0 to CardRole.NUMBER, 1 to CardRole.CVC)
    assertEquals(all, CardRules.inScope(all, listOf(null, null), null))
  }
}
