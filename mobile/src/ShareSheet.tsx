// Shared in (分享進來): the share is kept as a note the moment it arrives; this sheet shows where it
// came from, what was kept (read only), 「已經記下了…」, and a box for 「補一句」 with 「好了」. Upright it is a bottom
// sheet; on its side a panel in the middle.
import { useEffect, useState } from 'react';
import { Keyboard, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { PHONE_NOTE_TEXT_MAX } from '../../src/shared/phone.ts';
import { color, frame, ui } from './look';
import { roomToAdd, titleAndBody, type Note } from './notes';
import { Button, NoteStamp, SourceTag, useInsets } from './parts';
import { say, sourceLabel, type Lang } from './words';

export interface ShareSheetProps {
  lang: Lang;
  /** The note the share became; null hides the sheet. */
  note: Note | null;
  /** The share was longer than the computer takes and was cut (ph.share.cut). */
  cut: boolean;
  /** Paired: the note is on its way to the computer (「還在手機裡」), not only here. */
  paired: boolean;
  wide: boolean;
  /** 「補一句」, kept by the app so a second share arriving can save it first. */
  added: string;
  onAdd(text: string): void;
  /** Closing in any way keeps what was written in 「補一句」: the note is already kept, so nothing typed is lost. */
  onDone(): void;
}

export function ShareSheet(props: ShareSheetProps) {
  const { lang, note, wide, added } = props;
  const insets = useInsets();
  const [keyboard, setKeyboard] = useState(0);

  useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', (e) => setKeyboard(e.endCoordinates.height));
    const hidden = Keyboard.addListener('keyboardDidHide', () => setKeyboard(0));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);

  if (!note) return null;
  const { title, body } = titleAndBody(note.text);
  const source = sourceLabel(lang, note.fromApp) ?? say(lang, 'ph.share.any');
  const done = props.onDone;

  const content = (
    <>
      <View style={styles.head}>
        <SourceTag label={source} />
        <NoteStamp stamp={props.paired ? 'phone' : 'solo'} label={say(lang, props.paired ? 'ph.s.phone' : 'ph.s.solo')} />
      </View>
      {/* A long share scrolls inside its box, so 「補一句」 and 「好了」 stay on screen. */}
      <ScrollView style={styles.kept} contentContainerStyle={styles.keptInner} nestedScrollEnabled accessible accessibilityLabel={note.text}>
        <Text style={styles.title}>{title}</Text>
        {body !== '' && <Text style={styles.body}>{body}</Text>}
      </ScrollView>
      <Text style={styles.saved} accessibilityLiveRegion="polite">
        {say(lang, 'ph.share.saved')}
      </Text>
      {props.cut && (
        <Text testID="share-cut" style={styles.cut} accessibilityLiveRegion="polite">
          {say(lang, 'ph.share.cut', { n: PHONE_NOTE_TEXT_MAX })}
        </Text>
      )}
      <TextInput
        testID="share-add"
        style={styles.box}
        value={added}
        onChangeText={props.onAdd}
        placeholder={say(lang, 'ph.share.add')}
        placeholderTextColor={color.muted}
        maxLength={roomToAdd(note.text, PHONE_NOTE_TEXT_MAX)}
        multiline
        textAlignVertical="top"
        accessibilityLabel={say(lang, 'ph.share.add')}
      />
      <View style={styles.foot}>
        <Button testID="share-done" label={say(lang, 'ph.share.done')} kind="primary" onPress={done} />
      </View>
    </>
  );

  return (
    <Modal visible transparent animationType={wide ? 'fade' : 'slide'} onRequestClose={done} statusBarTranslucent navigationBarTranslucent>
      <View style={[styles.wrap, wide && { justifyContent: 'center', alignItems: 'center', paddingTop: insets.top + 12, paddingBottom: (keyboard || insets.bottom) + 12 }]}>
        <Pressable style={styles.dim} onPress={done} accessibilityLabel={say(lang, 'ph.share.done')} />
        {wide ? (
          <View style={[styles.panel, { marginLeft: insets.left, marginRight: insets.right }]}>
            <ScrollView contentContainerStyle={styles.inner} keyboardShouldPersistTaps="handled">
              {content}
            </ScrollView>
          </View>
        ) : (
          <View style={[styles.sheet, styles.inner, { paddingBottom: 14 + (keyboard || insets.bottom), paddingLeft: 16 + insets.left, paddingRight: 16 + insets.right }]}>
            {content}
          </View>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, justifyContent: 'flex-end' },
  dim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(13, 12, 11, 0.45)' },
  sheet: { backgroundColor: color.ivory, borderTopWidth: 3, borderTopColor: color.ink, paddingTop: 16 },
  panel: { ...frame, backgroundColor: color.ivory, width: '100%', maxWidth: 560, flexShrink: 1 },
  inner: { gap: 14, padding: 16 },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  kept: { ...frame, boxShadow: 'none', backgroundColor: color.surface, flexGrow: 0, maxHeight: 168 },
  keptInner: { paddingHorizontal: 12, paddingVertical: 10, gap: 4 },
  title: { fontFamily: ui, fontWeight: '900', fontSize: 15, lineHeight: 22, color: color.ink },
  body: { fontFamily: ui, fontWeight: '500', fontSize: 14, lineHeight: 21, color: color.ink },
  saved: { fontFamily: ui, fontWeight: '700', fontSize: 14, lineHeight: 21, color: color.ink },
  cut: { fontFamily: ui, fontWeight: '900', fontSize: 14, lineHeight: 21, color: color.vermilion },
  box: { ...frame, boxShadow: 'none', backgroundColor: color.surface, minHeight: 96, maxHeight: 200, paddingHorizontal: 12, paddingVertical: 10, fontFamily: ui, fontWeight: '500', fontSize: 16, lineHeight: 24, color: color.ink },
  foot: { flexDirection: 'row', justifyContent: 'flex-end' },
});
