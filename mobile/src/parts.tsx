// Small pieces the screens share: buttons, the stamp, the two drawn icons, and the system bar insets.
import { useEffect, useState, type ReactNode } from 'react';
import { Keyboard, Modal, Pressable, StatusBar, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { currentInsets, watchInsets, type Insets } from '../modules/ludyn-android';
import { color, frame, primaryFill, TOUCH, ui } from './look';
import type { Stamp } from './notes-db';

/** The system bars' insets in dp (edge to edge): nothing is drawn under the status bar or the gesture bar. */
export function useInsets(): Insets {
  const fallback: Insets = { top: StatusBar.currentHeight ?? 0, bottom: 0, left: 0, right: 0 };
  const [insets, setInsets] = useState<Insets>(() => currentInsets() ?? fallback);
  useEffect(() => watchInsets(setInsets), []);
  return insets;
}

type Kind = 'primary' | 'plain' | 'quiet' | 'gold' | 'danger';

export function Button(props: { label: string; onPress: () => void; kind?: Kind; disabled?: boolean; style?: StyleProp<ViewStyle>; testID?: string }) {
  const kind = props.kind ?? 'plain';
  // Turned off: grey with a solid frame and no shadow, not the kind's own fill (a primary's vermilion with muted text
  // read 1.7:1 and looked like a broken button). A quiet button stays a link, only greyed.
  const off = props.disabled && kind !== 'quiet';
  return (
    <Pressable
      testID={props.testID}
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: !!props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={({ pressed }) => [styles.button, off ? [styles.disabled, kind === 'primary' && styles.primarySize] : styles[kind], pressed && !props.disabled && styles.pressed, props.style]}
    >
      <Text style={[styles.buttonText, kind === 'quiet' && styles.quietText, kind === 'danger' && styles.dangerText, props.disabled && styles.disabledText]}>{props.label}</Text>
    </Pressable>
  );
}

/** A plain phone outline, drawn with views (no icon font, no SVG library). */
export function PhoneIcon({ size = 14, tint = color.ink }: { size?: number; tint?: string }) {
  const w = Math.round(size * 0.62);
  return (
    <View style={{ width: w, height: size, borderWidth: 1.6, borderColor: tint, borderRadius: 2, alignItems: 'center', justifyContent: 'flex-end', paddingBottom: 1 }}>
      <View style={{ width: Math.max(2, Math.round(w * 0.3)), height: 1.6, backgroundColor: tint }} />
    </View>
  );
}

/** The settings gear: eight teeth around a ring, drawn with views. */
export function GearIcon({ size = 26, tint = color.gold }: { size?: number; tint?: string }) {
  const tooth = { position: 'absolute' as const, width: size * 0.2, height: size, left: size * 0.4, top: 0, backgroundColor: tint };
  return (
    <View style={{ width: size, height: size }}>
      {[0, 45, 90, 135].map((deg) => (
        <View key={deg} style={[tooth, { transform: [{ rotate: `${deg}deg` }] }]} />
      ))}
      <View style={{ position: 'absolute', left: size * 0.14, top: size * 0.14, width: size * 0.72, height: size * 0.72, borderRadius: size, backgroundColor: tint, borderWidth: 1.5, borderColor: color.ink }} />
      <View style={{ position: 'absolute', left: size * 0.36, top: size * 0.36, width: size * 0.28, height: size * 0.28, borderRadius: size, backgroundColor: color.petrol, borderWidth: 1.5, borderColor: color.ink }} />
    </View>
  );
}

/** A computer screen on its foot, drawn with views. */
export function PcIcon({ size = 14, tint = color.ink }: { size?: number; tint?: string }) {
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View style={{ width: size, height: Math.round(size * 0.66), borderWidth: 1.6, borderColor: tint }} />
      <View style={{ width: Math.round(size * 0.45), height: 1.6, backgroundColor: tint, marginTop: 1 }} />
    </View>
  );
}

/** An envelope: a frame with its flap drawn as two short slanted lines. */
export function BoxIcon({ size = 14, tint = color.ink }: { size?: number; tint?: string }) {
  const h = Math.round(size * 0.72);
  const flap = { position: 'absolute' as const, top: 1, width: size * 0.56, height: 1.6, backgroundColor: tint };
  return (
    <View style={{ width: size, height: h, borderWidth: 1.6, borderColor: tint, overflow: 'hidden' }}>
      <View style={[flap, { left: -1, transform: [{ rotate: '32deg' }], transformOrigin: 'left' }]} />
      <View style={[flap, { right: -1, transform: [{ rotate: '-32deg' }], transformOrigin: 'right' }]} />
    </View>
  );
}

/**
 * A note's stamp: words, an icon and a frame, never colour alone. Only here: dotted,
 * upright. Still on the phone: dashed, warm. In the mailbox: solid, an envelope. On the computer (this one or another):
 * solid, mint, a screen. Changed on both: alert colours, the other way round. Sent and not confirmed: dashed, petrol on
 * ivory, an envelope, upright.
 */
export function NoteStamp({ stamp, label, spoken }: { stamp: Stamp; label: string; /** What the screen reader says, when the label is cut short. */ spoken?: string }) {
  const look = STAMPS[stamp];
  const icon = stamp === 'pc' ? <PcIcon size={13} tint={look.tint} /> : stamp === 'box' || stamp === 'lost' ? <BoxIcon size={13} tint={look.tint} /> : stamp === 'clash' ? <Text style={[styles.stampText, { color: look.tint }]}>⇄</Text> : <PhoneIcon size={13} tint={look.tint} />;
  return (
    <View style={[styles.stamp, { borderStyle: look.border, borderColor: look.tint, backgroundColor: look.fill, transform: [{ rotate: look.turn }] }]} accessible accessibilityLabel={spoken ?? label}>
      {icon}
      <Text style={[styles.stampText, { color: look.tint }]}>{label}</Text>
    </View>
  );
}

const STAMPS: Record<Stamp, { border: 'solid' | 'dashed' | 'dotted'; tint: string; fill: string; turn: string }> = {
  solo: { border: 'dotted', tint: color.ink, fill: color.ivory, turn: '0deg' },
  phone: { border: 'dashed', tint: color.warmText, fill: color.warmSoft, turn: '-2deg' },
  box: { border: 'solid', tint: color.petrol, fill: color.workingSoft, turn: '-2deg' },
  pc: { border: 'solid', tint: color.ink, fill: color.mintSoft, turn: '-2deg' },
  clash: { border: 'solid', tint: color.alertText, fill: color.alertSoft, turn: '1.5deg' },
  lost: { border: 'dashed', tint: color.petrol, fill: color.ivory, turn: '0deg' },
};

/** 「只在這支手機」. */
export function SoloStamp({ label }: { label: string }) {
  return <NoteStamp stamp="solo" label={label} />;
}

/** A label the computer put on a note (read only on the phone): 「#城堡遊戲」, 「@企劃」. */
export function Chip({ label }: { label: string }) {
  return (
    <View style={styles.tag} accessible accessibilityLabel={label}>
      <Text style={styles.stampText}>{label}</Text>
    </View>
  );
}

/** The keyboard's height while it is up (0 when down). */
export function useKeyboard(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', (e) => setHeight(e.endCoordinates.height));
    const hidden = Keyboard.addListener('keyboardDidHide', () => setHeight(0));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  return height;
}

/** A panel from the bottom over a dimmed screen (editing, unpairing, both sides changed); a tap outside or back closes it. */
export function BottomSheet({ onClose, closeLabel, children }: { onClose(): void; closeLabel: string; children: ReactNode }) {
  const insets = useInsets();
  const keyboard = useKeyboard();
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <View style={styles.sheetWrap}>
        <Pressable style={styles.dim} onPress={onClose} accessibilityLabel={closeLabel} />
        <View style={[styles.sheet, { paddingBottom: 14 + (keyboard || insets.bottom), paddingLeft: 16 + insets.left, paddingRight: 16 + insets.right, paddingTop: 16 }]}>{children}</View>
      </View>
    </Modal>
  );
}

/** Where a shared-in note came from (the share sheet, a card in the list): 「從 Chrome 分享來的」, or 「分享來的」 when the app is unknown. */
export function SourceTag({ label }: { label: string }) {
  return (
    <View style={styles.tag} accessible accessibilityLabel={label}>
      <Text style={styles.stampText}>{label}</Text>
    </View>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

const styles = StyleSheet.create({
  button: { ...frame, minHeight: TOUCH, minWidth: TOUCH, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: color.surface },
  primary: { backgroundImage: primaryFill, minWidth: 96 },
  primarySize: { minWidth: 96 },
  plain: {},
  gold: { backgroundColor: color.gold },
  quiet: { borderColor: 'transparent', boxShadow: 'none', backgroundColor: 'transparent', paddingHorizontal: 2, alignItems: 'flex-start' },
  /** --working-soft with --muted text: 4.51:1; the frame stays solid, in --muted. */
  disabled: { boxShadow: 'none', borderStyle: 'solid', borderColor: color.muted, backgroundColor: color.workingSoft },
  pressed: { transform: [{ translateX: 2 }, { translateY: 2 }], boxShadow: `1px 1px 0px ${color.ink}` },
  buttonText: { fontFamily: ui, fontWeight: '900', fontSize: 16, color: color.ink },
  quietText: { textDecorationLine: 'underline', fontSize: 15 },
  disabledText: { color: color.muted },
  dangerText: { color: color.alertText },
  /** 「取消配對」: the plain frame on the alert tint. */
  danger: { backgroundColor: color.alertSoft, borderColor: color.alertText },
  sheetWrap: { flex: 1, justifyContent: 'flex-end' },
  dim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(13, 12, 11, 0.45)' },
  sheet: { backgroundColor: color.ivory, borderTopWidth: 3, borderTopColor: color.ink, gap: 14, maxHeight: '92%' },
  stamp: { flexDirection: 'row', alignItems: 'center', gap: 5, borderWidth: 2, paddingLeft: 6, paddingRight: 8, paddingVertical: 2 },
  tag: { borderWidth: 1.5, borderColor: color.ink, backgroundColor: color.ivory, paddingHorizontal: 6, paddingVertical: 2, flexShrink: 1 },
  stampText: { fontFamily: ui, fontWeight: '900', fontSize: 12, color: color.ink },
  card: { ...frame, backgroundColor: color.ivory, padding: 14 },
});
