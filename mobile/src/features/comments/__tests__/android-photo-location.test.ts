/**
 * Android's system photo picker removes a photo's location unless the app asks
 * for it, which expo-image-picker has no option for: `patches/` adds the
 * request, and keeps a missing location from being posted as 0,0. Nothing else would show that an Expo upgrade had dropped it, so this
 * fails instead. Removing it on purpose: `docs/architecture/mobile.md`,
 * "Android photo location patch".
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const MOBILE = path.resolve(__dirname, '../../../..');
const PICKER = path.join(MOBILE, 'node_modules/expo-image-picker/android/src/main');
const resolveAndroid = () =>
  JSON.parse(
    execFileSync(
      process.execPath,
      [
        path.join(MOBILE, 'node_modules/expo-modules-autolinking/bin/expo-modules-autolinking.js'),
        ...['resolve', '--platform', 'android', '--json'],
      ],
      { cwd: MOBILE, encoding: 'utf8' },
    ),
  ) as {
    configuration: { buildFromSource?: string[] };
    modules: { packageName: string; projects: { name: string; sourceDir: string }[] }[];
  };

it('asks the system photo picker for the location, in the installed picker', () => {
  const contract = fs.readFileSync(
    path.join(PICKER, 'java/expo/modules/imagepicker/contracts/ImageLibraryContract.kt'),
    'utf8',
  );
  // The single-photo path the composer uses, and only the system picker's intent.
  expect(contract).toMatch(
    /return PickVisualMedia\(\)\.createIntent\(context, request\)\.apply \{[^}]*if \(action == MediaStore\.ACTION_PICK_IMAGES\) \{\s*putExtra\("android\.provider\.extra\.REQUEST_LOCATION_METADATA_ACCESS", true\)/,
  );
});

it('copies no GPS tag from a photo whose location is blanked, or exactly 0,0', () => {
  const utils = fs.readFileSync(
    path.join(PICKER, 'java/expo/modules/imagepicker/ImagePickerUtils.kt'),
    'utf8',
  );
  const copy = /fun copyExifData\([\s\S]*?\n\}/.exec(utils)![0];
  expect(copy).toContain('val hasPosition = sourceExif.latLong?.any { it != 0.0 } == true');
  // Before the tags are read, so nothing blanked reaches the posted file.
  expect(copy).toMatch(
    /EXIF_TAGS\s*\.filter \{ \(_, tag\) -> !omittableTags\.contains\(tag\) \}\s*\.filter \{ \(_, tag\) -> hasPosition \|\| !tag\.startsWith\("GPS"\) \}\s*\.map/,
  );
});

it('builds the picker from that source, not from the precompiled copy Expo ships', () => {
  const { configuration, modules } = resolveAndroid();
  const [project] = modules.find((m) => m.packageName === 'expo-image-picker')!.projects;
  expect(path.join(project.sourceDir, 'src/main')).toBe(PICKER);
  // Gradle matches these against the whole project name (`SettingsManager.kt`).
  const fromSource = configuration.buildFromSource ?? [];
  expect(fromSource.some((p) => new RegExp(`^(?:${p})$`).test(project.name))).toBe(true);
});

it('stops an install the patch no longer fits', () => {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(MOBILE, 'package.json'), 'utf8'));
  expect(scripts.postinstall).toBe('patch-package --error-on-fail');
});

it('needs no access to the photo library', () => {
  const manifests = [
    fs.readFileSync(path.join(PICKER, 'AndroidManifest.xml'), 'utf8'),
    fs.readFileSync(path.join(MOBILE, 'app.json'), 'utf8'),
  ].join('\n');
  expect(manifests).not.toMatch(/READ_MEDIA_(IMAGES|VIDEO|VISUAL)|ACCESS_MEDIA_LOCATION/);
});
