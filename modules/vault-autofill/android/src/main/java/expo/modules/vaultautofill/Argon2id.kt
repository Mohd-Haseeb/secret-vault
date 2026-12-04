package expo.modules.vaultautofill

import org.bouncycastle.crypto.generators.Argon2BytesGenerator
import org.bouncycastle.crypto.params.Argon2Parameters

/**
 * Argon2id v1.3 (Bouncy Castle), matching @noble/hashes argon2id(utf8(password), salt,
 * { t, m, p, dkLen }) byte for byte; `memoryKiB` is Argon2's `m`. Used for v2 backups, whose
 * pure-JS derivation takes minutes on Hermes. Bounds mirror src/backup/backupCrypto.ts.
 */
object Argon2id {
  fun derive(
    password: ByteArray,
    salt: ByteArray,
    iterations: Int,
    memoryKiB: Int,
    parallelism: Int,
    dkLen: Int = 32,
  ): ByteArray {
    require(iterations in 1..16) { "iterations" }
    require(memoryKiB in 1024..1_048_576) { "memory" }
    require(parallelism in 1..8) { "parallelism" }
    require(salt.size in 8..64) { "salt" }
    require(dkLen in 4..64) { "dkLen" }
    val params = Argon2Parameters.Builder(Argon2Parameters.ARGON2_id)
      .withVersion(Argon2Parameters.ARGON2_VERSION_13)
      .withIterations(iterations)
      .withMemoryAsKB(memoryKiB)
      .withParallelism(parallelism)
      .withSalt(salt)
      .build()
    val generator = Argon2BytesGenerator()
    generator.init(params)
    val out = ByteArray(dkLen)
    generator.generateBytes(password, out)
    return out
  }
}
