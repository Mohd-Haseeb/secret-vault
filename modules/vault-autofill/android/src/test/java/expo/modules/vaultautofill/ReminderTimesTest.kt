package expo.modules.vaultautofill

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReminderTimesTest {
  @Test
  fun keepsFutureTimesOnceSortedAndCapped() {
    assertEquals(listOf(11L, 20L), ReminderTimes.upcoming(listOf(20L, 5L, 11L, 20L, 10L), 10L))
    assertEquals(ReminderTimes.MAX, ReminderTimes.upcoming((1L..50L).toList(), 0L).size)
  }

  @Test
  fun noticesAMissedReminder() {
    assertTrue(ReminderTimes.missed(listOf(5L, 20L), 10L))
    assertFalse(ReminderTimes.missed(listOf(20L), 10L))
  }

  @Test
  fun storesOnlyTimes() {
    assertEquals("1,2", ReminderTimes.encode(listOf(1L, 2L)))
    assertEquals(listOf(1L, 2L), ReminderTimes.decode("1,2"))
    assertTrue(ReminderTimes.decode(null).isEmpty())
    assertTrue(ReminderTimes.decode("").isEmpty())
  }
}
