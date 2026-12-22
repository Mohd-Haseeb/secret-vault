package expo.modules.vaultautofill

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CardFormatTest {
  private val expiry = CardFormat.Expiry(8, 2027)

  private fun text(maxLength: Int = -1, hint: String = "", html: String = "") =
    CardFormat.expiryText(expiry, maxLength, hint, html)

  @Test
  fun parsesTheVaultsExpiry() {
    assertEquals(expiry, CardFormat.parseExpiry("08/27"))
    assertEquals(expiry, CardFormat.parseExpiry(" 8 - 2027 "))
    listOf("", "13/27", "00/27", "0827", "08/7", "soon").forEach { assertNull(it, CardFormat.parseExpiry(it)) }
  }

  @Test
  fun aCardIsGoodUntilTheEndOfItsMonth() {
    assertFalse(CardFormat.isExpired(expiry, 2027, 8))
    assertTrue(CardFormat.isExpired(expiry, 2027, 9))
    assertTrue(CardFormat.isExpired(expiry, 2028, 1))
    assertEquals("•••• 1234 · 08/27", CardFormat.describe("1234", "08/27", 2027, 8))
    assertEquals("•••• 1234 · Expired 08/27", CardFormat.describe("1234", "08/2027", 2027, 9))
    assertEquals("•••• 1234", CardFormat.describe("1234", "", 2027, 9))
  }

  @Test
  fun numberAndLastFour() {
    assertEquals("4111111111111234", CardFormat.number("4111 1111-1111 1234"))
    assertEquals("1234", CardFormat.lastFour("4111 1111 1111 1234"))
  }

  @Test
  fun expiryFormatFollowsPlaceholderAndLength() {
    assertEquals("08/27", text())
    assertEquals("08/27", text(maxLength = 5))
    assertEquals("0827", text(maxLength = 4))
    assertEquals("08 / 27", text(maxLength = 7))
    assertEquals("08/2027", text(maxLength = 7, hint = "mm/yyyy"))
    assertEquals("08 / 2027", text(hint = "mm / yyyy"))
    assertEquals("08 / 27", text(hint = "mm / yy"))
    assertEquals("08-27", text(hint = "mm-yy"))
    assertEquals("0827", text(hint = "mmyy"))
    assertEquals("08/27", text(maxLength = 5, hint = "mm / yy"))
    assertEquals("08/2027", text(maxLength = 9))
    assertEquals("2027-08", text(html = "month"))
  }

  @Test
  fun separateMonthAndYear() {
    assertEquals("08", CardFormat.monthText(expiry, 2))
    assertEquals("8", CardFormat.monthText(expiry, 1))
    assertEquals("2027", CardFormat.yearText(expiry, -1, ""))
    assertEquals("27", CardFormat.yearText(expiry, 2, ""))
    assertEquals("27", CardFormat.yearText(expiry, -1, "yy"))
    assertEquals("2027", CardFormat.yearText(expiry, -1, "yyyy"))
  }

  @Test
  fun dropDownsArePickedByTheirText() {
    val numbered = listOf("Month") + (1..12).map { it.toString().padStart(2, '0') }
    assertEquals(8, CardFormat.monthOption(numbered, 8))
    assertEquals(1, CardFormat.monthOption(numbered, 1))
    assertEquals(7, CardFormat.monthOption((1..12).map { "$it - month" }, 8))
    assertEquals(2, CardFormat.monthOption(listOf("Jun", "Jul", "Aug"), 8))
    // Names in another language: by position.
    val french = listOf("Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre")
    assertEquals(7, CardFormat.monthOption(french, 8))
    assertEquals(8, CardFormat.monthOption(listOf("Mois") + french, 8))
    assertEquals(-1, CardFormat.monthOption(listOf("2026", "2027"), 8))
    assertEquals(2, CardFormat.yearOption(listOf("Year", "2026", "2027"), 2027))
    assertEquals(1, CardFormat.yearOption(listOf("26", "27"), 2027))
    assertEquals(-1, CardFormat.yearOption(listOf("2030"), 2027))
  }
}
