import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

const mobile = path.resolve(import.meta.dirname, '..')
const tools = process.env.MODMIND_ANDROID_TOOLS || 'D:/Codex/UserData/tools/android'
const sdk = process.env.ANDROID_SDK_ROOT || path.join(tools, 'sdk')
const jsonCache = path.join(process.env.GRADLE_USER_HOME || path.join(tools, 'gradle-cache'), 'caches/modules-2/files-2.1/org.json/json')
const json = process.env.MODMIND_TEST_JSON_JAR || (await fs.readdir(jsonCache, { recursive: true })).filter(file => file.endsWith('.jar'))
  .sort().map(file => path.join(jsonCache, file)).at(-1)
assert.ok(json, 'Supply the cached org.json JVM test jar as MODMIND_TEST_JSON_JAR')
const output = path.join(mobile, 'test-results/link-object-interop')
await fs.mkdir(output, { recursive: true })
const temporary = await fs.mkdtemp(path.join(output, 'run-'))
const code = path.join(mobile, 'android/app/src/main/java/dev/modmind/mobile')
const android = path.join(sdk, 'platforms/android-35/android.jar')
const classpath = [json, android, temporary].join(path.delimiter)
const test = path.join(temporary, 'LinkFixture.java')
await fs.writeFile(test, `
package dev.modmind.mobile;
import java.io.File;
import java.lang.reflect.Method;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;
import javax.crypto.Cipher;
import javax.crypto.AEADBadTagException;
import org.json.JSONArray;
public final class LinkFixture {
  public static void main(String[] args) throws Exception {
    Path folder = Path.of(args[0]);
    byte[] key = MobileLinkExchange.derive(new byte[32], "session-fixture",
        new JSONArray().put("modmind-link-handoff-v1").put("mobile").put("desktop").put("project"));
    System.out.println(Base64.getEncoder().encodeToString(key));
    Method prepare = MobileLinkExchange.class.getDeclaredMethod("prepare", File.class, File.class, byte[].class, int.class);
    prepare.setAccessible(true);
    File directory = Files.createDirectory(folder.resolve("blocks")).toFile();
    Object[] arguments = { folder.resolve("payload").toFile(), directory, key, 32 * 1024 * 1024 };
    String metadata = prepare.invoke(null, arguments).toString();
    if (!metadata.equals(prepare.invoke(null, arguments).toString())) throw new AssertionError("retry changed object manifest");
    System.out.println(metadata);
    File storage = Files.createDirectory(folder.resolve("storage")).toFile();
    Object[] backup = { folder.resolve("payload").toFile(), storage, key, 128 * 1024 * 1024 };
    JSONArray original = (JSONArray) prepare.invoke(null, backup);
    Path cached = storage.toPath().resolve("objects.json");
    JSONArray stale = new JSONArray(original.toString());
    stale.getJSONObject(0).put("unused", 1).put("sizeBytes", 1);
    Files.writeString(cached, stale.toString());
    JSONArray rebuilt = (JSONArray) prepare.invoke(null, backup);
    if (!original.similar(rebuilt)) throw new AssertionError("backup retry sent stale descriptors");
    Files.write(storage.toPath().resolve("block-1"), new byte[12]);
    try {
      prepare.invoke(null, backup);
      throw new AssertionError("accepted a truncated storage block");
    } catch (java.lang.reflect.InvocationTargetException e) {
      if (!(e.getCause() instanceof java.io.IOException)) throw e;
    }
    Method cipher = MobileLinkExchange.class.getDeclaredMethod("cipher", int.class, byte[].class, byte[].class);
    cipher.setAccessible(true);
    byte[] incoming = Files.readAllBytes(folder.resolve("incoming"));
    byte[] header = java.util.Arrays.copyOf(incoming, 24);
    Cipher decoder = (Cipher) cipher.invoke(null, Cipher.DECRYPT_MODE, key, header);
    Files.write(folder.resolve("decoded"), decoder.doFinal(incoming, 24, incoming.length - 24));
    incoming[incoming.length - 1] ^= 1;
    decoder = (Cipher) cipher.invoke(null, Cipher.DECRYPT_MODE, key, header);
    try {
      decoder.doFinal(incoming, 24, incoming.length - 24);
      throw new AssertionError("accepted tampered tag");
    } catch (AEADBadTagException expected) { }
  }
}
`)
const secret = Buffer.alloc(32)
const info = JSON.stringify(['modmind-link-handoff-v1', 'mobile', 'desktop', 'project'])
const key = Buffer.from(hkdfSync('sha256', secret, Buffer.from('session-fixture'), Buffer.from(info), 32))
const incoming = Buffer.from('桌面发送给手机的 MML1 加密块')
const header = Buffer.alloc(24)
header.write('MML1')
header.writeUInt32BE(1, 8)
randomBytes(12).copy(header, 12)
const encoder = createCipheriv('aes-256-gcm', key, header.subarray(12))
encoder.setAAD(header)
await fs.writeFile(path.join(temporary, 'incoming'), Buffer.concat([header, encoder.update(incoming), encoder.final(), encoder.getAuthTag()]))
const payload = randomBytes(8 * 1024 ** 2 + 100)
await fs.writeFile(path.join(temporary, 'payload'), payload)

const java = name => process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', name + (process.platform === 'win32' ? '.exe' : '')) : name
execFileSync(java('javac'), ['-encoding', 'UTF-8', '-cp', classpath, '-d', temporary,
  path.join(code, 'MobileLink.java'), path.join(code, 'MobileLinkExchange.java'), test], { windowsHide: true })
const [javaKey, encoded] = execFileSync(java('java'), ['-cp', classpath, 'dev.modmind.mobile.LinkFixture', temporary], {
  encoding: 'utf8', windowsHide: true
}).trim().split(/\r?\n/)
assert.deepEqual(Buffer.from(javaKey, 'base64'), key)
assert.deepEqual(await fs.readFile(path.join(temporary, 'decoded')), incoming)
const objects = JSON.parse(encoded)
assert.equal(objects.length, 2)
const parts = []
for (const [index, object] of objects.entries()) {
  const bytes = await fs.readFile(path.join(temporary, 'blocks', 'block-' + index))
  assert.equal(bytes.subarray(0, 4).toString(), 'MML1')
  assert.equal(bytes.readUInt32BE(4), index)
  assert.equal(bytes.readUInt32BE(8), objects.length)
  assert.equal(bytes.length, object.sizeBytes)
  assert.equal(createHash('sha256').update(bytes).digest('base64'), object.sha256)
  const decoder = createDecipheriv('aes-256-gcm', key, bytes.subarray(12, 24))
  decoder.setAAD(bytes.subarray(0, 24))
  decoder.setAuthTag(bytes.subarray(-16))
  parts.push(decoder.update(bytes.subarray(24, -16)), decoder.final())
}
assert.deepEqual(Buffer.concat(parts), payload)
console.log('PASS Android Java and Node derive the same key, read each other’s blocks, preserve retry hashes, and reject a tampered tag')
