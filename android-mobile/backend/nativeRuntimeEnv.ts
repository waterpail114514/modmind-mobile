/** Keep the bundled Android linker and certificates, without inheriting API credentials. */
export function nativeRuntimeEnv():NodeJS.ProcessEnv {
  const result:NodeJS.ProcessEnv={}
  for(const key of ['PATH','SystemRoot','TEMP','TMP','TMPDIR','PREFIX','ANDROID_ROOT','ANDROID_DATA','LD_LIBRARY_PATH','LD_PRELOAD','SSL_CERT_FILE','NODE_EXTRA_CA_CERTS','OPENSSL_CONF'])if(process.env[key])result[key]=process.env[key]
  return result
}
