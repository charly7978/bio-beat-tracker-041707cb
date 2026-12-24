// Exportar solo el proyecto Android, sin claves locales ni cachés del IDE.
import { cpSync, readFileSync, writeFileSync, mkdtempSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, basename } from 'node:path';

mkdirSync('dist-android', { recursive: true });
const out = mkdtempSync('dist-android/BioBeat-');
const copy = (source, target) => cpSync(source, join(out, target), { recursive: true });
const tracked = execFileSync('git', ['ls-files', '-z', 'android/'], { encoding: 'utf8' });
for (const file of tracked.split('\0').filter(Boolean)) {
  if (/\.(keystore|jks|p12|pem|apk|aab)$|local\.properties$/.test(file)) continue;
  copy(file, file.slice('android/'.length));
}
for (const dir of ['app/src/main/assets/public', 'capacitor-cordova-android-plugins/cordova.variables.gradle']) {
  copy('android/' + dir, dir);
}
const settings = readFileSync('android/capacitor.settings.gradle', 'utf8');
const portable = settings.replace(/\.\.\/node_modules\/(@[^/]+\/[^/]+)\/(android|capacitor)'/g, (_, pkg, sub) => {
  const target = 'modules/' + pkg.replace('@', '').replace('/', '-');
  cpSync('node_modules/' + pkg + '/' + sub, join(out, target), {
    recursive: true,
    filter: path => !['build', '.gradle', '.idea', 'local.properties'].includes(basename(path)),
  });
  copy('node_modules/' + pkg + '/LICENSE', target + '/LICENSE');
  return './' + target + "'";
});
if (portable.includes('node_modules')) throw Error('Revisar rutas de plugins de Capacitor');
writeFileSync(join(out, 'capacitor.settings.gradle'), portable);
copy('docs/ANDROID-STUDIO.md', 'README.md');
console.log('Abrir en Android Studio:', out);
