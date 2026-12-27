// The camera's explanation and the scanner: the app's own words about the camera first, then Android's question;
// then the back camera's preview full screen with the four aiming corners, the hint on top and 「取消」 at the bottom.
// The first code read goes to the pairing (Link.pairScanned), which says whether it is a LUDYN pairing code.
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { askCamera, hasCamera, ScannerView } from '../modules/ludyn-android';
import { color, ui } from './look';
import { Button, useInsets } from './parts';
import { say, type Lang } from './words';

export interface ScanProps {
  lang: Lang;
  onCode(text: string): void;
  onCancel(): void;
}

/** Whether this build can scan in the app: the native view is there. */
export const canScan = ScannerView !== null;

export function Scan(props: ScanProps) {
  const { lang } = props;
  const insets = useInsets();
  const [allowed, setAllowed] = useState<boolean | null>(() => (hasCamera() ? true : null));
  const [refused, setRefused] = useState(false);

  useEffect(() => {
    // Allowed in Android's settings meanwhile: straight to the preview.
    if (allowed === null && hasCamera()) setAllowed(true);
  }, [allowed]);

  if (!allowed || !ScannerView) {
    return (
      <View style={[styles.ask, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 16, paddingLeft: insets.left + 20, paddingRight: insets.right + 20 }]}>
        <Text style={styles.askText} accessibilityRole="header">
          {say(lang, 'ph.cam.why')}
        </Text>
        {refused && <Text style={styles.askNote}>{say(lang, 'ph.cam.no')}</Text>}
        <View style={styles.askRow}>
          <Button testID="cam-cancel" label={say(lang, 'cancel')} onPress={props.onCancel} />
          <Button
            testID="cam-allow"
            kind="primary"
            label={say(lang, 'ph.cam.allow')}
            onPress={() => {
              void askCamera().then((yes) => {
                setAllowed(yes);
                setRefused(!yes);
              });
            }}
          />
        </View>
      </View>
    );
  }

  return (
    <View style={styles.page}>
      <ScannerView
        style={StyleSheet.absoluteFill}
        active
        onCode={(event) => props.onCode(event.nativeEvent.text)}
        onTrouble={() => {
          setAllowed(false);
          setRefused(true);
        }}
      />
      <View style={[styles.top, { paddingTop: insets.top + 16 }]} pointerEvents="none">
        <Text style={styles.aim}>{say(lang, 'ph.cam.aim')}</Text>
      </View>
      <View style={styles.frame} pointerEvents="none" accessibilityElementsHidden>
        <View style={[styles.corner, styles.tl]} />
        <View style={[styles.corner, styles.tr]} />
        <View style={[styles.corner, styles.bl]} />
        <View style={[styles.corner, styles.br]} />
      </View>
      <View style={[styles.bottom, { paddingBottom: insets.bottom + 20 }]}>
        <Button testID="scan-cancel" label={say(lang, 'cancel')} onPress={props.onCancel} />
      </View>
    </View>
  );
}

const CORNER = 34;
const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.ink },
  ask: { flex: 1, backgroundColor: color.page, justifyContent: 'center', gap: 18 },
  askText: { fontFamily: ui, fontWeight: '700', fontSize: 17, lineHeight: 26, color: color.ink },
  askNote: { fontFamily: ui, fontWeight: '500', fontSize: 14, lineHeight: 21, color: color.alertText },
  askRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  top: { position: 'absolute', left: 0, right: 0, top: 0, alignItems: 'center', paddingHorizontal: 20 },
  aim: { fontFamily: ui, fontWeight: '900', fontSize: 16, color: color.ivory, backgroundColor: 'rgba(13, 12, 11, 0.6)', paddingHorizontal: 12, paddingVertical: 6 },
  frame: { position: 'absolute', alignSelf: 'center', top: '28%', width: 240, height: 240 },
  corner: { position: 'absolute', width: CORNER, height: CORNER, borderColor: color.gold },
  tl: { left: 0, top: 0, borderLeftWidth: 4, borderTopWidth: 4 },
  tr: { right: 0, top: 0, borderRightWidth: 4, borderTopWidth: 4 },
  bl: { left: 0, bottom: 0, borderLeftWidth: 4, borderBottomWidth: 4 },
  br: { right: 0, bottom: 0, borderRightWidth: 4, borderBottomWidth: 4 },
  bottom: { position: 'absolute', left: 0, right: 0, bottom: 0, alignItems: 'center' },
});
