// Editing a note (改一張): a bottom sheet over the list with the note's text and 「分享成文字」. Not paired:
// 「刪掉（還沒送出）」 and 「存」. On the computer: what the computer added, read only, and 「從手機拿掉（電腦上的留著）」.
// A note sent before the pairing ended with no word that it arrived offers 「變回只在這支手機」 after a warning that the
// computer may then have it twice; nothing else takes it off the phone, since it may or may not be there.
import { useEffect, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import type { NoteView } from './notes-db';
import { color, frame, ui } from './look';
import { BottomSheet, Button, Chip, NoteStamp } from './parts';
import { say, stampWords, tagWords, type Lang } from './words';

export interface EditSheetProps {
  lang: Lang;
  note: NoteView | null;
  onSave(id: string, text: string): void;
  onShare(text: string): void;
  /** 「刪掉」 or 「從手機拿掉」, whichever the note allows. */
  onTakeOff(note: NoteView): void;
  onMakeSolo(note: NoteView): void;
  onClose(): void;
}

export function EditSheet(props: EditSheetProps) {
  const { lang, note } = props;
  const [text, setText] = useState('');
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    setText(note?.text ?? '');
    setAsking(false);
  }, [note]);

  if (!note) return null;
  const changed = text !== note.text;
  const empty = text.trim() === '';
  const stamp = stampWords(lang, note.stamp, note.elsewhere);
  const shown = stampWords(lang, note.stamp, note.elsewhere, true);
  const chips = tagWords(note.tags);

  return (
    <BottomSheet onClose={props.onClose} closeLabel={say(lang, 'cancel')}>
      <View style={styles.head}>
        <Text style={styles.heading} accessibilityRole="header">
          {say(lang, 'ph.edit.title')}
        </Text>
        <NoteStamp stamp={note.stamp} label={shown} spoken={stamp} />
      </View>
      {note.follows && note.stamp === 'pc' && <Text style={styles.p}>{say(lang, 'ph.edit.sent')}</Text>}
      {note.notSent && <Text style={styles.warn}>{say(lang, 'ph.handed')}</Text>}
      {chips.length > 0 && (
        <View style={styles.chips}>
          <Text style={styles.small}>{say(lang, 'ph.edit.pcfields')}</Text>
          {chips.map((chip) => (
            <Chip key={chip} label={chip} />
          ))}
        </View>
      )}
      <TextInput
        testID="edit-box"
        style={styles.box}
        value={text}
        onChangeText={setText}
        multiline
        textAlignVertical="top"
        accessibilityLabel={say(lang, 'ph.edit.title')}
      />
      <Button testID="share-one" label={say(lang, 'ph.out.one')} onPress={() => props.onShare(text)} disabled={empty} style={styles.share} />
      {note.stamp === 'lost' &&
        (asking ? (
          <View style={styles.ask} accessibilityLiveRegion="polite">
            <Text style={styles.pInk}>{say(lang, 'ph.lost.how')}</Text>
            <View style={styles.foot}>
              <Button testID="lost-keep" label={say(lang, 'pc.keep')} onPress={() => setAsking(false)} />
              <Button testID="lost-solo-yes" label={say(lang, 'ph.lost.solo')} kind="primary" onPress={() => props.onMakeSolo(note)} />
            </View>
          </View>
        ) : (
          <Button testID="lost-solo" label={say(lang, 'ph.lost.solo')} onPress={() => setAsking(true)} style={styles.share} />
        ))}
      <View style={styles.foot}>
        {note.takeOff === 'delete' ? (
          <Button testID="delete" label={say(lang, 'ph.edit.delete')} kind="quiet" onPress={() => props.onTakeOff(note)} style={styles.shrink} />
        ) : note.takeOff === 'remove' ? (
          <Button testID="remove" label={say(lang, 'ph.edit.remove')} kind="quiet" onPress={() => props.onTakeOff(note)} style={styles.shrink} />
        ) : (
          <View />
        )}
        <Button testID="save" label={say(lang, 'ph.edit.save')} kind="primary" disabled={!changed || empty} onPress={() => props.onSave(note.id, text)} />
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  heading: { fontFamily: ui, fontWeight: '900', fontSize: 18, color: color.ink },
  p: { fontFamily: ui, fontWeight: '500', fontSize: 14, lineHeight: 21, color: color.muted },
  pInk: { fontFamily: ui, fontWeight: '500', fontSize: 14, lineHeight: 21, color: color.ink },
  warn: { fontFamily: ui, fontWeight: '700', fontSize: 14, lineHeight: 21, color: color.alertText, backgroundColor: color.alertSoft, paddingHorizontal: 10, paddingVertical: 6 },
  small: { fontFamily: ui, fontWeight: '700', fontSize: 12, color: color.muted },
  chips: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  box: { ...frame, boxShadow: 'none', backgroundColor: color.surface, minHeight: 96, maxHeight: 240, paddingHorizontal: 12, paddingVertical: 10, fontFamily: ui, fontWeight: '500', fontSize: 16, lineHeight: 24, color: color.ink },
  share: { alignSelf: 'flex-start' },
  ask: { gap: 10, borderWidth: 2, borderStyle: 'dashed', borderColor: color.edge, padding: 10 },
  foot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  shrink: { flexShrink: 1 },
});
