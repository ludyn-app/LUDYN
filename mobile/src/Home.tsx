// The notes (速記): the top bar, the note box, and the list. Paired: each note's stamp and the computer's labels,
// the question about notes from before pairing, the network label in the top bar, and the warning on a note changed
// after it was handed on. A pairing that ended has its notice on top.
import { useEffect, useRef, useState } from 'react';
import { AppState, Image, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type TextInputInstance } from 'react-native';
import { clock, listSections, titleAndBody } from './notes';
import type { Notice, NoteView } from './notes-db';
import type { Net, Trouble } from './link/sync.ts';
import { color, frame, TOUCH, ui } from './look';
import { Button, Chip, GearIcon, NoteStamp, SourceTag, useInsets } from './parts';
import { say, sourceLabel, stampWords, tagWords, type Lang } from './words';

const logo = require('../../assets/branding/logo.png');

export interface HomeProps {
  lang: Lang;
  notes: NoteView[];
  wide: boolean;
  /** Paired now: the hint, the empty list and the legend speak of the computer. */
  paired: boolean;
  /** The paired computer's name ('' when it gave none). */
  pcName: string;
  net: Net;
  trouble: Trouble | null;
  /** How many notes from before pairing to ask about (0: none, or answered). */
  carry: number;
  onCarry(send: boolean): void;
  notice: Notice | null;
  onNotice(): void;
  /** Not paired, in a build with a mailbox: the way to pair is on the list itself, not only in Settings. */
  canPair: boolean;
  onPair(): void;
  /** A deleted note that can still be brought back. */
  gone: NoteView | null;
  onJot(text: string): boolean;
  onOpen(note: NoteView): void;
  onSettings(): void;
  onUndo(): void;
  /** Any other action closes the undo bar, and the note is deleted then. */
  onAct(): void;
}

export function Home(props: HomeProps) {
  const { lang, wide } = props;
  const insets = useInsets();
  const [draft, setDraft] = useState('');
  const [showEarlier, setShowEarlier] = useState(false);
  const [keyboard, setKeyboard] = useState(0);
  const input = useRef<TextInputInstance>(null);

  useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', (e) => setKeyboard(e.endCoordinates.height));
    const hidden = Keyboard.addListener('keyboardDidHide', () => setKeyboard(0));
    // Every time the app comes to the front, the box has the focus and the keyboard is up.
    const front = AppState.addEventListener('change', (state) => {
      if (state === 'active') input.current?.focus();
    });
    return () => {
      shown.remove();
      hidden.remove();
      front.remove();
    };
  }, []);

  const { sections, earlier } = listSections(props.notes, new Date(), showEarlier);
  const empty = props.notes.length === 0;

  const jot = () => {
    props.onAct();
    if (props.onJot(draft)) {
      setDraft('');
      input.current?.focus();
    }
  };

  const compose = (
    <View style={[styles.compose, wide && styles.composeWide, wide && { paddingBottom: 14 + (keyboard ? 0 : insets.bottom) }]}>
      <TextInput
        ref={input}
        testID="note-box"
        style={[styles.box, wide && styles.boxWide]}
        value={draft}
        onChangeText={(text) => {
          if (props.gone) props.onAct();
          setDraft(text);
        }}
        placeholder={say(lang, 'ph.note.ph')}
        placeholderTextColor={color.muted}
        multiline
        autoFocus
        textAlignVertical="top"
        accessibilityLabel={say(lang, 'ph.note.ph')}
      />
      <View style={styles.composeRow}>
        <Text style={styles.hint}>{say(lang, props.paired ? 'ph.note.hint' : 'ph.solo.hint')}</Text>
        <Button testID="jot" label={say(lang, 'ph.note.save')} kind="primary" onPress={jot} disabled={draft.trim() === ''} />
      </View>
    </View>
  );

  const list = (
    <View style={styles.listArea}>
      {/* Notices: above the undo bar; an ended pairing (with 知道了) above a sending trouble (until it is over). */}
      {props.notice && (
        <View style={styles.notice} accessibilityLiveRegion="polite">
          <Text style={styles.noticeText}>{say(lang, props.notice === 'removed' ? 'ph.notice.removed' : 'ph.notice.untold')}</Text>
          <Button testID="notice-ok" label={say(lang, 'ph.notice.ok')} onPress={props.onNotice} style={styles.noticeOk} />
        </View>
      )}
      {props.trouble && (
        <View style={styles.notice} accessibilityLiveRegion="polite">
          <Text style={styles.noticeText}>{say(lang, props.trouble === 'refused' ? 'ph.set.refused' : 'ph.set.version')}</Text>
        </View>
      )}
      {props.gone && (
        <View style={styles.toast} accessibilityLiveRegion="polite">
          <Text style={styles.toastText}>{say(lang, 'ph.undo.gone', { title: titleAndBody(props.gone.text).title })}</Text>
          <Button testID="undo" label={say(lang, 'ph.undo')} kind="gold" onPress={props.onUndo} style={styles.undo} />
        </View>
      )}
      <ScrollView contentContainerStyle={[styles.list, { paddingBottom: 16 + (keyboard ? 0 : insets.bottom) }]} keyboardShouldPersistTaps="handled">
        {props.canPair && !props.paired && (
          <View style={styles.pairCard}>
            <Text style={styles.hint}>{say(lang, 'ph.pair.home')}</Text>
            <Button testID="home-pair" label={say(lang, 'ph.pair.title')} kind="primary" onPress={props.onPair} />
          </View>
        )}
        {props.carry > 0 && (
          <View style={styles.carry}>
            <Text style={styles.carryLine}>{say(lang, 'ph.carry.line', { n: props.carry })}</Text>
            <Text style={styles.hint}>{props.pcName !== '' ? say(lang, 'ph.carry.how', { pc: props.pcName }) : say(lang, 'ph.carry.how.any')}</Text>
            <View style={styles.carryRow}>
              <Button testID="carry-keep" label={say(lang, 'pc.keep')} onPress={() => props.onCarry(false)} />
              <Button testID="carry-send" label={say(lang, 'ph.carry.send')} kind="primary" onPress={() => props.onCarry(true)} />
            </View>
          </View>
        )}
        {empty ? (
          <View style={styles.empty}>
            <Text style={styles.emptyText}>{say(lang, props.paired ? 'ph.empty' : 'ph.solo.empty')}</Text>
          </View>
        ) : (
          <>
            {sections.map((section) => (
              <View key={section.key} style={styles.section}>
                <Text style={styles.day} accessibilityRole="header">
                  {section.label.kind === 'today' ? say(lang, 'ph.day.today') : section.label.kind === 'yesterday' ? say(lang, 'ph.day.yday') : section.label.text}
                </Text>
                {section.notes.map((note) => (
                  <NoteCard key={note.id} note={note} lang={lang} onPress={() => props.onOpen(note)} />
                ))}
              </View>
            ))}
            {earlier > 0 && (
              <Button
                testID="earlier"
                label={say(lang, 'ph.more', { n: earlier })}
                onPress={() => {
                  props.onAct();
                  setShowEarlier(true);
                }}
                style={styles.more}
              />
            )}
            <Text style={styles.legend}>{say(lang, props.paired ? 'ph.s.legend' : 'ph.solo.legend')}</Text>
          </>
        )}
      </ScrollView>
    </View>
  );

  return (
    <View style={[styles.page, { paddingBottom: keyboard, paddingLeft: insets.left, paddingRight: insets.right }]}>
      <View style={[styles.bar, { paddingTop: insets.top }]}>
        <View style={styles.brand}>
          <Image source={logo} style={styles.logo} accessibilityIgnoresInvertColors />
          <Text style={styles.brandText}>LUDYN</Text>
        </View>
        {props.paired && props.net !== 'ok' && (
          <View style={styles.net} accessibilityLiveRegion="polite" accessibilityHint={props.net === 'none' ? say(lang, 'ph.net.off.how') : undefined}>
            <Text style={styles.netText}>{say(lang, props.net === 'none' ? 'ph.net.off' : props.net === 'box' ? 'ph.net.box' : 'ph.net.pc')}</Text>
          </View>
        )}
        <Pressable
          testID="settings"
          accessibilityRole="button"
          accessibilityLabel={say(lang, 'ph.set.title')}
          onPress={props.onSettings}
          style={styles.gear}
        >
          <GearIcon />
        </Pressable>
      </View>
      {wide ? (
        <View style={styles.wide}>
          {compose}
          {list}
        </View>
      ) : (
        <>
          {compose}
          {list}
        </>
      )}
    </View>
  );
}

function NoteCard({ note, lang, onPress }: { note: NoteView; lang: Lang; onPress: () => void }) {
  const { title, body } = titleAndBody(note.text);
  const stamp = stampWords(lang, note.stamp, note.elsewhere);
  const shown = stampWords(lang, note.stamp, note.elsewhere, true);
  const source = sourceLabel(lang, note.fromApp);
  const chips = tagWords(note.tags);
  const handed = note.notSent ? say(lang, 'ph.handed') : null;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={[title, clock(new Date(note.writtenAt)), source, ...chips, stamp, handed].filter(Boolean).join('. ')} style={({ pressed }) => [styles.card, pressed && styles.cardPressed]}>
      <Text style={styles.title}>{title}</Text>
      {body !== '' && (
        <Text style={styles.body} numberOfLines={2}>
          {body}
        </Text>
      )}
      <View style={styles.meta}>
        <View style={styles.when}>
          <Text style={styles.time}>{clock(new Date(note.writtenAt))}</Text>
          {source !== null && <SourceTag label={source} />}
        </View>
        <NoteStamp stamp={note.stamp} label={shown} spoken={stamp} />
      </View>
      {chips.length > 0 && (
        <View style={styles.chips}>
          {chips.map((chip) => (
            <Chip key={chip} label={chip} />
          ))}
        </View>
      )}
      {handed && <Text style={styles.handed}>{handed}</Text>}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.page },
  bar: { backgroundColor: color.petrol, borderBottomWidth: 3, borderBottomColor: color.ink, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 14, paddingRight: 4 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56 },
  logo: { width: 30, height: 30 },
  brandText: { fontFamily: ui, fontWeight: '900', fontSize: 18, color: color.ivory, letterSpacing: 0.5 },
  gear: { width: TOUCH + 4, height: TOUCH + 4, alignItems: 'center', justifyContent: 'center' },
  wide: { flex: 1, flexDirection: 'row' },
  compose: { padding: 14, gap: 10, borderBottomWidth: 3, borderBottomColor: color.ink, backgroundColor: color.page },
  composeWide: { width: 340, borderBottomWidth: 0, borderRightWidth: 3, borderRightColor: color.ink },
  box: { ...frame, backgroundColor: color.ivory, minHeight: 96, maxHeight: 200, paddingHorizontal: 12, paddingVertical: 10, fontFamily: ui, fontWeight: '500', fontSize: 16, lineHeight: 24, color: color.ink },
  boxWide: { flex: 1, maxHeight: undefined },
  composeRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  hint: { flex: 1, fontFamily: ui, fontWeight: '500', fontSize: 12, lineHeight: 18, color: color.muted },
  listArea: { flex: 1 },
  list: { paddingHorizontal: 14, paddingTop: 12, gap: 14 },
  section: { gap: 12 },
  day: { fontFamily: ui, fontWeight: '900', fontSize: 13, color: color.muted, marginBottom: -2 },
  card: { ...frame, backgroundColor: color.ivory, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 10, gap: 4, marginRight: 3 },
  cardPressed: { backgroundColor: color.page },
  title: { fontFamily: ui, fontWeight: '900', fontSize: 16, lineHeight: 23, color: color.ink },
  body: { fontFamily: ui, fontWeight: '500', fontSize: 15, lineHeight: 22, color: color.ink },
  meta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 6 },
  when: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  time: { fontFamily: ui, fontWeight: '700', fontSize: 12, color: color.muted },
  more: { alignSelf: 'flex-start' },
  legend: { fontFamily: ui, fontWeight: '500', fontSize: 12, lineHeight: 18, color: color.muted },
  empty: { marginTop: 6, padding: 18, borderWidth: 2, borderStyle: 'dashed', borderColor: color.edge },
  emptyText: { fontFamily: ui, fontWeight: '500', fontSize: 15, lineHeight: 24, color: color.muted, textAlign: 'center' },
  toast: { marginHorizontal: 14, marginTop: 10, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 14, paddingRight: 8, paddingVertical: 8, backgroundColor: color.ink, boxShadow: `3px 3px 0px ${color.ink}` },
  toastText: { flex: 1, fontFamily: ui, fontWeight: '700', fontSize: 14, lineHeight: 20, color: color.ivory },
  undo: { minWidth: 72, borderColor: color.ink },
  net: { borderWidth: 2, borderColor: color.ivory, paddingHorizontal: 8, paddingVertical: 2, marginLeft: 'auto', marginRight: 6 },
  netText: { fontFamily: ui, fontWeight: '900', fontSize: 12, color: color.ivory },
  // As the computer's .notice: ivory, a 2.5px ink frame, a 10px gold strip on the left.
  notice: { marginHorizontal: 14, marginTop: 10, gap: 8, paddingVertical: 12, paddingRight: 12, paddingLeft: 12, borderWidth: 2.5, borderLeftWidth: 10, borderColor: color.ink, borderLeftColor: color.gold, backgroundColor: color.ivory },
  noticeText: { fontFamily: ui, fontWeight: '700', fontSize: 14, lineHeight: 21, color: color.ink },
  noticeOk: { alignSelf: 'flex-end' },
  pairCard: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderWidth: 2, borderStyle: 'dashed', borderColor: color.edge },
  carry: { ...frame, backgroundColor: color.warmSoft, padding: 12, gap: 8, marginRight: 3 },
  carryLine: { fontFamily: ui, fontWeight: '900', fontSize: 15, lineHeight: 22, color: color.ink },
  carryRow: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 },
  handed: { marginTop: 6, fontFamily: ui, fontWeight: '700', fontSize: 13, lineHeight: 19, color: color.alertText, backgroundColor: color.alertSoft, paddingHorizontal: 8, paddingVertical: 4 },
});
