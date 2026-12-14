/**
 * EliteOffice: sign the packaged macOS app with the fork's self-signed
 * certificate (electron-builder `afterPack` hook).
 *
 * electron-builder only signs with an identity macOS trusts, and a
 * self-signed certificate is not one, so the build skips its own signing
 * (CSC_IDENTITY_AUTO_DISCOVERY=false) and this hook signs the .app before the
 * dmg and zip are made. The signature pins this one certificate, which is what
 * Squirrel.Mac checks before it lets an update replace the running app: every
 * release must be signed with the same certificate.
 *
 * Runs only when ELITEOFFICE_SIGN_IDENTITY is set (the certificate's common
 * name); ELITEOFFICE_SIGN_KEYCHAIN names the keychain that holds it. Without
 * the variable the hook does nothing and the build stays unsigned, as before.
 *
 * Hardened runtime stays off: it exists for notarization, which needs an
 * Apple Developer ID, and its library validation would refuse the app's own
 * frameworks under a certificate with no Apple team id.
 */
const { signAsync } = require('@electron/osx-sign')
const { join } = require('node:path')

exports.default = async function eliteofficeSelfSign(context) {
  const identity = (process.env.ELITEOFFICE_SIGN_IDENTITY || '').trim()
  if (!identity || context.electronPlatformName !== 'darwin') return
  const appPath = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  const keychain = (process.env.ELITEOFFICE_SIGN_KEYCHAIN || '').trim() || undefined
  console.log(`[eliteoffice-self-sign] signing ${appPath} as "${identity}"`)
  await signAsync({
    app: appPath,
    platform: 'darwin',
    identity,
    keychain,
    identityValidation: false,
    preAutoEntitlements: false,
    optionsForFile: () => ({ hardenedRuntime: false, timestamp: 'none' }),
  })
  console.log('[eliteoffice-self-sign] signed')
}
