// Both sides changed a note (兩邊都改了): the stamp and the question; the phone's text and the computer's, one above the
// other (side by side when wide), each with 「留這版」; then 「兩版都留（分成兩張）」 and how the other side follows.
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import type { PhoneNoteKeep } from '../../src/shared/phone.ts';
import { clock } from './notes';
import type { NoteView } from './notes-db';
import { color, frame, ui } from './look';
import { BottomSheet, Button, NoteStamp } from './parts';
import { say, type Lang } from './words';

export interface ClashSheetProps {
  lang: Lang;
  note: NoteView | null;
  wide: boolean;
  onKeep(note: NoteView, keep: PhoneNoteKeep['keep']): void;
  onClose(): void;
}

export function ClashSheet(props: ClashSheetProps) {
  const { lang, note } = props;
  if (!note || !note.conflict) return null;
  const side = (testID: string, label: string, text: string, keep: PhoneNoteKeep['keep']) => (
    <View style={[styles.side, props.wide && styles.sideWide]}>
      <Text style={styles.label}>{label}</Text>
      <ScrollView style={styles.textBox} nestedScrollEnabled>
        <Text style={styles.text}>{text}</Text>
      </ScrollView>
      <Button testID={testID} label={say(lang, 'cf.keep')} kind="primary" onPress={() => props.onKeep(note, keep)} style={styles.keep} />
    </View>
  );
  return (
    <BottomSheet onClose={props.onClose} closeLabel={say(lang, 'cancel')}>
      <View style={styles.head}>
        <NoteStamp stamp="clash" label={say(lang, 'cf.tag')} />
      </View>
      <Text style={styles.ask} accessibilityRole="header">
        {say(lang, 'cf.ask')}
      </Text>
      <View style={[styles.sides, props.wide && styles.sidesWide]}>
        {side('keep-phone', say(lang, 'cf.phone', { time: clock(new Date(note.editedAt)) }), note.text, 'phone')}
        {side('keep-desk', say(lang, 'cf.pc.plain'), note.conflict.deskText, 'desk')}
      </View>
      <Button testID="keep-both" label={say(lang, 'cf.both')} onPress={() => props.onKeep(note, 'both')} style={styles.keep} />
      <Text style={styles.p}>{say(lang, 'cf.other')}</Text>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row' },
  ask: { fontFamily: ui, fontWeight: '900', fontSize: 16, lineHeight: 24, color: color.ink },
  sides: { gap: 12 },
  sidesWide: { flexDirection: 'row' },
  side: { ...frame, boxShadow: 'none', backgroundColor: color.surface, padding: 10, gap: 8 },
  sideWide: { flex: 1 },
  label: { fontFamily: ui, fontWeight: '700', fontSize: 12, color: color.muted },
  textBox: { maxHeight: 140 },
  text: { fontFamily: ui, fontWeight: '500', fontSize: 15, lineHeight: 22, color: color.ink },
  keep: { alignSelf: 'flex-start' },
  p: { fontFamily: ui, fontWeight: '500', fontSize: 13, lineHeight: 20, color: color.muted },
});
