/**
 * Proof of concept screen for the device-test checklist in `README.md`: pick a
 * format and a watch app, then try each way out of the app and read back what
 * the handoff layer reported.
 *
 * Not app UI: it uses bare React Native components, not the `navigation/`
 * scroll containers or the theme, which the real screen must.
 * To run it, copy it and `handoff.ts` into a dev build as a temporary route
 * (`mobile/app/handoff-poc.tsx` re-exporting this component).
 */

import { useState } from 'react';
import { Platform, Pressable, ScrollView, Text, View } from 'react-native';
import {
  WATCH_APPS,
  handoffActions,
  openWith,
  saveToDevice,
  shareFile,
  writeHandoffFile,
  type HandoffAction,
  type HandoffFormat,
  type HandoffPlatform,
  type WatchAppId,
} from './handoff';

export interface HandoffSample {
  fileName: string;
  contents: string | Uint8Array;
}

interface Props {
  /** One real export per format, e.g. the files in `poc/watch-export/fit/samples/`. */
  samples: Partial<Record<HandoffFormat, HandoffSample>>;
}

const ACTION_LABEL: Record<HandoffAction, string> = {
  'open-with': 'Open with…',
  share: 'Share',
  save: 'Save to device',
};

export default function HandoffExampleScreen({ samples }: Props) {
  const platform = Platform.OS as HandoffPlatform;
  const formats = Object.keys(samples) as HandoffFormat[];
  const [format, setFormat] = useState<HandoffFormat>(formats[0] ?? 'gpx');
  const [app, setApp] = useState<WatchAppId>('coros');
  const [log, setLog] = useState<string[]>([]);

  const run = async (action: HandoffAction) => {
    const sample = samples[format];
    if (!sample) return;
    const line = (text: string) => setLog(lines => [`${format} / ${app} / ${action}: ${text}`, ...lines]);
    try {
      const file = writeHandoffFile(sample.fileName, sample.contents, format);
      if (action === 'share') {
        await shareFile(file, format);
        line('share sheet closed');
      } else if (action === 'open-with') {
        line(JSON.stringify(await openWith(file, format, app)));
      } else {
        line(JSON.stringify(await saveToDevice(file, format)));
      }
    } catch (error) {
      line(`threw: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
      <Text>Format</Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {formats.map(f => (
          <Pressable key={f} onPress={() => setFormat(f)} accessibilityRole="button">
            <Text style={{ fontWeight: f === format ? '700' : '400' }}>{f.toUpperCase()}</Text>
          </Pressable>
        ))}
      </View>
      <Text>Watch app</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {(Object.keys(WATCH_APPS) as WatchAppId[]).map(id => (
          <Pressable key={id} onPress={() => setApp(id)} accessibilityRole="button">
            <Text style={{ fontWeight: id === app ? '700' : '400' }}>{WATCH_APPS[id].label}</Text>
          </Pressable>
        ))}
      </View>
      <Text>
        {WATCH_APPS[app].label} on {platform}: {WATCH_APPS[app].route[platform]} ({WATCH_APPS[app].confidence[platform]}
        )
      </Text>
      {handoffActions(platform, app).map(action => (
        <Pressable
          key={action}
          onPress={() => void run(action)}
          accessibilityRole="button"
          style={{ padding: 12, borderWidth: 1, borderRadius: 8 }}
        >
          <Text>{ACTION_LABEL[action]}</Text>
        </Pressable>
      ))}
      {log.map((entry, i) => (
        <Text key={`${i}-${entry}`} selectable>
          {entry}
        </Text>
      ))}
    </ScrollView>
  );
}
