package expo.modules.vaultautofill

import android.content.SharedPreferences
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import javax.crypto.Cipher

private class GatePrefs : SharedPreferences {
  val map = HashMap<String, Any?>()
  var failCommits = false
  override fun getAll(): MutableMap<String, *> = HashMap(map)
  override fun getString(key: String, def: String?) = map[key] as? String ?: def
  override fun getStringSet(key: String, def: MutableSet<String>?) = def
  override fun getInt(key: String, def: Int) = map[key] as? Int ?: def
  override fun getLong(key: String, def: Long) = map[key] as? Long ?: def
  override fun getFloat(key: String, def: Float) = map[key] as? Float ?: def
  override fun getBoolean(key: String, def: Boolean) = map[key] as? Boolean ?: def
  override fun contains(key: String) = map.containsKey(key)
  override fun registerOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit
  override fun unregisterOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit
  override fun edit() = object : SharedPreferences.Editor {
    private val ops = ArrayList<() -> Unit>()
    private fun op(f: () -> Unit) = apply { ops += f }
    override fun putString(k: String, v: String?) = op { map[k] = v }
    override fun putStringSet(k: String, v: MutableSet<String>?) = op { map[k] = v }
    override fun putInt(k: String, v: Int) = op { map[k] = v }
    override fun putLong(k: String, v: Long) = op { map[k] = v }
    override fun putFloat(k: String, v: Float) = op { map[k] = v }
    override fun putBoolean(k: String, v: Boolean) = op { map[k] = v }
    override fun remove(k: String) = op { map.remove(k) }
    override fun clear() = op { map.clear() }
    override fun commit(): Boolean {
      if (failCommits) return false
      ops.forEach { it() }
      return true
    }
    override fun apply() { commit() }
  }
}

private class GateFakeCipher : BlobCipher {
  var broken = false
  override fun encrypt(plain: ByteArray) = String(plain, Charsets.UTF_8).reversed()
  override fun decrypt(encoded: String): ByteArray {
    if (broken) throw IllegalStateException("keystore busy")
    return encoded.reversed().toByteArray(Charsets.UTF_8)
  }
  override fun deleteKey() = Unit
}

private class GateFakeBioKey : BiometricKey {
  var created = 0
  var valid = false
  override fun create() { created++; valid = true }
  override fun cipher(): Cipher? = if (valid) Cipher.getInstance("AES/GCM/NoPadding") else null
  override fun delete() { valid = false }
}

class VaultGateTest {
  private val prefs = GatePrefs()
  private val cipher = GateFakeCipher()
  private val bio = GateFakeBioKey()
  private var now = 1_000_000L
  private val gate = VaultGate(prefs, cipher, bio) { now }

  private fun verifier(password: String, salt: Byte = 1): GateVerifier {
    val s = ByteArray(16) { salt }
    return GateVerifier(s, 10, Pbkdf2.deriveSha256(password.toByteArray(), s, 10, 32))
  }

  private fun failTimes(n: Int): VaultGate.Check {
    var last = VaultGate.Check(false, 0)
    repeat(n) { last = gate.check("wrong") }
    return last
  }

  @Test fun offUntilSet() {
    assertFalse(gate.isOn())
    gate.set(verifier("hunter22"), "off")
    assertTrue(gate.isOn())
    assertTrue(gate.check("hunter22").ok)
    assertFalse(gate.check("hunter2").ok)
  }

  @Test fun composedAndDecomposedAccentsAreTheSamePassword() {
    gate.set(verifier("caf\u00e9-pass"), "off")
    assertTrue(gate.check("cafe\u0301-pass").ok)
  }

  @Test fun waitsAfterFiveWrongTriesEvenForTheRightPassword() {
    gate.set(verifier("hunter22"), "off")
    assertEquals(0L, failTimes(4).waitMs)
    assertEquals(30_000L, gate.check("wrong").waitMs)
    now += 29_000
    val early = gate.check("hunter22")
    assertFalse(early.ok)
    assertEquals(1_000L, early.waitMs)
    now += 1_000
    assertTrue(gate.check("hunter22").ok)
    assertEquals(0L, failTimes(4).waitMs) // a right password starts the count again
  }

  @Test fun waitsGrow() {
    assertEquals(listOf(0L, 0L, 30_000L, 60_000L, 300_000L, 900_000L, 900_000L), listOf(0, 4, 5, 6, 7, 8, 50).map(GateRules::penaltyMs))
  }

  @Test fun aRebootStartsTheWaitAgain() {
    gate.set(verifier("hunter22"), "off")
    failTimes(5)
    now = 5_000 // elapsedRealtime restarted
    assertEquals(30_000L, gate.check("hunter22").waitMs)
    now += 10_000
    assertEquals(20_000L, gate.check("hunter22").waitMs)
    now += 20_000
    assertTrue(gate.check("hunter22").ok)
  }

  @Test fun resendingTheSamePasswordKeepsTheCountAndANewOneClearsIt() {
    gate.set(verifier("hunter22"), "off")
    failTimes(5)
    gate.set(verifier("hunter22"), "keep")
    assertEquals(30_000L, gate.check("hunter22").waitMs)
    gate.set(verifier("other-pass", 2), "keep")
    assertTrue(gate.check("other-pass").ok)
  }

  @Test fun anUnreadableVerifierAcceptsNothingAndStaysOn() {
    gate.set(verifier("hunter22"), "off")
    cipher.broken = true
    assertTrue(gate.isOn())
    assertFalse(gate.check("hunter22").ok)
    assertFalse(gate.check("").ok)
    assertTrue(gate.check("hunter22").unchecked) // "couldn't check", not "wrong"
    cipher.broken = false
    assertFalse(gate.check("wrong one").unchecked)
  }

  @Test fun aFailedWriteIsReportedAndNeverCountsAsAFreeTry() {
    prefs.failCommits = true
    assertThrows(IllegalStateException::class.java) { gate.set(verifier("hunter22"), "off") }
    assertFalse(gate.isOn())
    prefs.failCommits = false
    gate.set(verifier("hunter22"), "off")
    prefs.failCommits = true
    assertFalse(gate.check("hunter22").ok)
  }

  @Test fun onlyCreateBindsBiometrics() {
    gate.set(verifier("hunter22"), "off")
    assertNull(gate.biometricCipher())
    gate.set(verifier("hunter22"), "create")
    assertEquals(1, bio.created)
    assertNotNull(gate.biometricCipher())
    bio.valid = false // a fingerprint was added: the Keystore dropped the key
    assertNull(gate.biometricCipher())
    gate.set(verifier("hunter22"), "keep") // the app's re-send on launch
    assertEquals(1, bio.created)
    assertNull(gate.biometricCipher())
  }

  @Test fun clearTurnsItOff() {
    gate.set(verifier("hunter22"), "create")
    gate.clear()
    assertFalse(gate.isOn())
    assertNull(gate.biometricCipher())
    assertFalse(gate.check("hunter22").ok)
  }
}
