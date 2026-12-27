// Pairing with the computer: how to pair, the confirm screen for a scanned or opened link, typing the code, waiting
// for the yes on the computer, paired, and not paired. The phone shows only what the computer or the mailbox answered;
// src/link/link.ts does the talking, pair-view.ts says which words go with which answer. The computer's QR code opens
// LUDYN from the system camera (App Links); a build without the scanner says to use the camera and offers the typed
// code. The paired screen goes back to the notes by itself after a moment.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Image, ScrollView, StyleSheet, Text, TextInput, View, Pressable, type TextInputInstance } from 'react-native';
import { normalizePairCode } from '../../src/shared/phone.ts';
import type { LinkState } from './link/link.ts';
import { color, frame, mono, TOUCH, ui } from './look';
import { boxes, failureView, timeLeft, typeIntoBox, wordsShown } from './pair-view';
import { Button, PhoneIcon, useInsets } from './parts';
import { canScan, Scan } from './Scan';
import { say, type Lang } from './words';

const logo = require('../../assets/branding/logo.png');

export interface PairProps {
  lang: Lang;
  wide: boolean;
  state: LinkState;
  onConnect(code: string): void;
  /** A code read by the scanner. */
  onScanned(text: string): void;
  /** The user said to pair with the link on the confirm screen. */
  onConfirm(): void;
  /** Gives up the try or the wait (cancel while typing, connecting or waiting). */
  onCancel(): void;
  /** Back to the notes (back, or 開始記 once paired). */
  onBack(): void;
  /** A failure was seen and the user goes on (the button under it, or changing the typed code). */
  onDismiss(): void;
}

export function Pair(props: PairProps) {
  const { lang, state } = props;
  const insets = useInsets();
  const [view, setView] = useState<'start' | 'code' | 'scan'>('start');
  const [code, setCode] = useState('');
  // The link the user said to pair with: shown, without its buttons, while the phone connects.
  const [confirmed, setConfirmed] = useState<Extract<LinkState, { step: 'confirm' }> | null>(null);
  useEffect(() => {
    if (state.step !== 'connecting' && state.step !== 'confirm') setConfirmed(null);
  }, [state.step]);
  const failed = state.step === 'failed' ? failureView(state.why) : null;

  let body: ReactNode;
  let bar: 'back' | 'brand' = 'brand';
  // The camera screens cover the whole screen, bars and all.
  if (view === 'scan' && (state.step === 'none' || state.step === 'removed'))
    return (
      <Scan
        lang={lang}
        onCode={(text) => {
          setView('start');
          props.onScanned(text);
        }}
        onCancel={() => setView('start')}
      />
    );
  const asked = state.step === 'confirm' ? state : state.step === 'connecting' ? confirmed : null;
  if (asked) {
    bar = 'back';
    body = (
      <Confirm
        lang={lang}
        ask={asked}
        busy={state.step === 'connecting'}
        onPair={() => {
          setConfirmed(asked);
          props.onConfirm();
        }}
        onCancel={() => {
          props.onCancel();
          setView('start');
        }}
      />
    );
  } else if (state.step === 'waiting') body =<Waiting lang={lang} words={state.words} until={state.until} onCancel={props.onCancel} />;
  else if (state.step === 'paired') body = <Paired lang={lang} name={state.deskName} onGo={props.onBack} />;
  else if (failed?.screen === 'fail')
    body = (
      <Failed
        lang={lang}
        word={failed.word}
        onAgain={() => {
          const scanned = state.step === 'failed' && (state.why === 'scan_expired' || state.why === 'scan_notours');
          props.onDismiss();
          setCode('');
          setView(scanned ? 'start' : 'code');
        }}
      />
    );
  else if (view === 'code' || state.step === 'connecting' || failed) {
    bar = 'back';
    body = (
      <CodeEntry
        lang={lang}
        code={code}
        busy={state.step === 'connecting'}
        failed={failed?.screen === 'code' ? failed : null}
        onCode={(next) => {
          if (failed) props.onDismiss();
          setCode(next);
        }}
        onConnect={() => props.onConnect(code)}
        onCancel={() => {
          props.onCancel();
          setView('start');
        }}
      />
    );
  } else {
    bar = 'back';
    body = <Start lang={lang} onCode={() => setView('code')} onScan={canScan ? () => setView('scan') : undefined} />;
  }

  return (
    <View style={[styles.page, { paddingLeft: insets.left, paddingRight: insets.right, paddingBottom: insets.bottom }]}>
      <View style={[styles.bar, { paddingTop: insets.top }]}>
        {bar === 'back' ? (
          <Pressable
            testID="pair-back"
            accessibilityRole="button"
            accessibilityLabel={say(lang, 'ph.back')}
            onPress={() => {
              if (state.step === 'confirm' || state.step === 'connecting' || failed) props.onCancel();
              setView('start');
              props.onBack();
            }}
            style={styles.back}
          >
            <Text style={styles.backText}>‹ {say(lang, 'ph.back')}</Text>
          </Pressable>
        ) : (
          <View style={styles.brand}>
            <Image source={logo} style={styles.logo} accessibilityIgnoresInvertColors />
            <Text style={styles.brandText}>LUDYN</Text>
          </View>
        )}
      </View>
      {body}
    </View>
  );
}

/** How to pair: 「開始掃描」 where the build has the scanner, and the typed code. */
function Start({ lang, onCode, onScan }: { lang: Lang; onCode(): void; onScan?: () => void }) {
  return (
    <>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.h1} accessibilityRole="header">
          {say(lang, 'ph.pair.title')}
        </Text>
        <Text style={styles.lead}>{say(lang, 'ph.pair.how')}</Text>
        <Text style={styles.note}>{say(lang, 'ph.pair.no')}</Text>
        {!onScan && <Text style={styles.lead}>{say(lang, 'ph.pair.camera')}</Text>}
        <ScreenPicture lang={lang} />
      </ScrollView>
      <View style={styles.actions}>
        {onScan && <Button testID="pair-scan" kind="primary" label={say(lang, 'ph.pair.start')} onPress={onScan} style={styles.wideButton} />}
        <Button testID="pair-code" label={say(lang, 'ph.code.go')} onPress={onCode} style={styles.wideButton} />
      </View>
    </>
  );
}

/** The computer's Settings › Phone with a QR code, drawn with views (no picture of a real QR code). */
function ScreenPicture({ lang }: { lang: Lang }) {
  const cells = [1, 0, 1, 1, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 1, 0, 0, 1, 1];
  return (
    <View style={styles.picture} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <View style={styles.monitor}>
        <Text style={styles.monitorLabel}>{lang === 'zh' ? '設定 › 手機' : 'Settings › Phone'}</Text>
        <View style={styles.qr}>
          {cells.map((on, i) => (
            <View key={i} style={[styles.qrCell, on ? styles.qrOn : null]} />
          ))}
        </View>
      </View>
      <View style={styles.stand} />
    </View>
  );
}

function CodeEntry(props: {
  lang: Lang;
  code: string;
  busy: boolean;
  failed: { word: Parameters<typeof say>[1]; red: boolean; blocked: boolean } | null;
  onCode(code: string): void;
  onConnect(): void;
  onCancel(): void;
}) {
  const { lang, code, failed } = props;
  const inputs = useRef<Array<TextInputInstance | null>>([]);
  const [focus, setFocus] = useState(0);
  useEffect(() => {
    inputs.current[focus]?.focus();
  }, [focus]);
  const ready = normalizePairCode(code) !== null && !props.busy && !failed?.blocked;
  const shown = boxes(code);
  return (
    <>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.h1} accessibilityRole="header">
          {say(lang, 'ph.code.go')}
        </Text>
        <Text style={styles.small}>{say(lang, 'ph.code.how')}</Text>
        <View style={styles.boxes}>
          {shown.map((part, i) => (
            <View key={i} style={styles.boxRow}>
              {i > 0 && <Text style={styles.dash}>-</Text>}
              <TextInput
                ref={(input) => {
                  inputs.current[i] = input;
                }}
                testID={`code-${i}`}
                accessibilityLabel={`${say(lang, 'ph.code.go')} ${i + 1}/5`}
                value={part}
                onChangeText={(value) => {
                  const next = typeIntoBox(code, i, value);
                  props.onCode(next.code);
                  setFocus(next.focus);
                }}
                onKeyPress={(event) => {
                  if (event.nativeEvent.key === 'Backspace' && part === '' && i > 0) setFocus(i - 1);
                }}
                onFocus={() => setFocus(i)}
                autoCapitalize="characters"
                autoCorrect={false}
                autoComplete="off"
                keyboardType="visible-password"
                editable={!props.busy}
                style={[styles.box, failed?.red && styles.boxWrong]}
              />
            </View>
          ))}
        </View>
        {failed && (
          <Text testID="code-problem" accessibilityLiveRegion="assertive" accessibilityRole="alert" style={[styles.problem, !failed.red && styles.problemPlain]}>
            {say(lang, failed.word)}
          </Text>
        )}
      </ScrollView>
      <View style={[styles.actions, styles.row]}>
        <Button testID="code-cancel" kind="quiet" label={say(lang, 'cancel')} onPress={props.onCancel} />
        <Button testID="code-connect" kind="primary" label={say(lang, 'ph.code.connect')} onPress={props.onConnect} disabled={!ready} />
      </View>
    </>
  );
}

/**
 * A scanned or opened pairing link, before anything goes to the mailbox: the pairing code to hold against the computer's
 * screen, and the mailbox it goes through. A link from someone else's computer shows a code the user's own does not.
 */
function Confirm(props: { lang: Lang; ask: { code: string; host: string }; busy: boolean; onPair(): void; onCancel(): void }) {
  const { lang, ask } = props;
  return (
    <>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.h1} accessibilityRole="header">
          {say(lang, 'ph.ask.title')}
        </Text>
        <Text style={styles.lead}>{say(lang, 'ph.ask.how')}</Text>
        <View style={styles.checkCard} accessible accessibilityLabel={`${say(lang, 'ph.ask.code')} ${ask.code.split('').join(' ')}`}>
          <Text style={styles.checkLabel}>{say(lang, 'ph.ask.code')}</Text>
          <View style={styles.checkBox}>
            <Text testID="ask-code" style={styles.askCode}>
              {ask.code}
            </Text>
          </View>
        </View>
        <Text testID="ask-box" style={styles.small}>
          {say(lang, 'ph.ask.box', { host: ask.host })}
        </Text>
        <Text style={styles.leadBold}>{say(lang, 'ph.ask.not')}</Text>
      </ScrollView>
      <View style={[styles.actions, styles.row]}>
        <Button testID="ask-cancel" kind="quiet" label={say(lang, 'cancel')} onPress={props.onCancel} />
        <Button testID="ask-pair" kind="primary" label={say(lang, props.busy ? 'ph.ask.busy' : 'ph.ask.go')} onPress={props.onPair} disabled={props.busy} />
      </View>
    </>
  );
}

function Waiting({ lang, words, until, onCancel }: { lang: Lang; words: string; until: string; onCancel(): void }) {
  const [now, setNow] = useState(Date.now());
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
      setTick((n) => (n + 1) % 3);
    }, 1000);
    return () => clearInterval(timer);
  }, []);
  const dots = [color.ink, color.gold, color.vermilion];
  return (
    <>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.h1} accessibilityRole="header">
          {say(lang, 'ph.wait.title')}
        </Text>
        <Text style={styles.lead}>{say(lang, 'ph.wait.how')}</Text>
        <Text testID="wait-left" style={styles.note}>
          {say(lang, 'ph.wait.left', { left: timeLeft(lang, Date.parse(until) - now) })}
        </Text>
        <View style={styles.checkCard} accessible accessibilityLabel={`${say(lang, 'pc.ask.label')} ${words.split('').join(' ')}`}>
          <Text style={styles.checkLabel}>{say(lang, 'pc.ask.label')}</Text>
          <View style={styles.checkBox}>
            <Text testID="check-code" style={styles.checkCode}>
              {wordsShown(words)}
            </Text>
          </View>
          <View style={styles.dots}>
            {dots.map((dot, i) => (
              <View key={i} style={[styles.dot, { backgroundColor: dots[(i + tick) % 3] }]} />
            ))}
          </View>
        </View>
      </ScrollView>
      <View style={[styles.actions, styles.center]}>
        <Button testID="wait-cancel" kind="quiet" label={say(lang, 'cancel')} onPress={onCancel} />
      </View>
    </>
  );
}

/** How long the paired screen stays before the notes come back by themselves (pairing in three steps: no fourth tap). */
export const PAIRED_SHOWN_MS = 4000;

function Paired({ lang, name, onGo }: { lang: Lang; name: string; onGo(): void }) {
  const go = useRef(onGo);
  go.current = onGo;
  useEffect(() => {
    const timer = setTimeout(() => go.current(), PAIRED_SHOWN_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.h1} accessibilityRole="header">
          {say(lang, 'ph.ok.title')}
        </Text>
        <Text style={styles.leadBold}>{name ? say(lang, 'ph.ok.to', { pc: name }) : say(lang, 'ph.ok.toany')}</Text>
        <View style={[styles.tile, styles.tileOk]}>
          <View style={styles.screen}>
            <View style={styles.screenInner} />
          </View>
          <View style={styles.screenFoot} />
        </View>
      </ScrollView>
      <View style={styles.actions}>
        <Button testID="paired-go" kind="primary" label={say(lang, 'ph.ok.go')} onPress={onGo} style={styles.wideButton} />
      </View>
    </>
  );
}

function Failed({ lang, word, onAgain }: { lang: Lang; word: Parameters<typeof say>[1]; onAgain(): void }) {
  return (
    <>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.h1} accessibilityRole="header">
          {say(lang, 'ph.pair.title')}
        </Text>
        <Text testID="fail-why" style={styles.leadBold} accessibilityLiveRegion="polite">
          {say(lang, word)}
        </Text>
        <View style={[styles.tile, styles.tileFail]}>
          <PhoneIcon size={46} />
        </View>
      </ScrollView>
      <View style={styles.actions}>
        {/* The way back from here is the typed code. */}
        <Button testID="fail-again" kind="primary" label={say(lang, 'ph.code.go')} onPress={onAgain} style={styles.wideButton} />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.page },
  bar: { backgroundColor: color.petrol, borderBottomWidth: 3, borderBottomColor: color.ink, flexDirection: 'row', alignItems: 'center', paddingLeft: 4, paddingRight: 16 },
  back: { minHeight: 56, minWidth: TOUCH, justifyContent: 'center', paddingHorizontal: 10 },
  backText: { fontFamily: ui, fontWeight: '900', fontSize: 15, color: color.ivory },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, paddingLeft: 10 },
  logo: { width: 30, height: 30 },
  brandText: { fontFamily: ui, fontWeight: '900', fontSize: 18, color: color.ivory, letterSpacing: 0.5 },
  content: { padding: 20, gap: 12, flexGrow: 1 },
  h1: { fontFamily: ui, fontWeight: '900', fontSize: 24, color: color.ink, marginTop: 8 },
  lead: { fontFamily: ui, fontWeight: '500', fontSize: 15, lineHeight: 24, color: color.ink },
  leadBold: { fontFamily: ui, fontWeight: '700', fontSize: 15, lineHeight: 24, color: color.ink },
  small: { fontFamily: ui, fontWeight: '500', fontSize: 13, lineHeight: 20, color: color.ink },
  note: { fontFamily: ui, fontWeight: '700', fontSize: 12, lineHeight: 18, color: color.muted },
  actions: { paddingHorizontal: 20, paddingBottom: 16, paddingTop: 8, gap: 12 },
  row: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 24 },
  center: { alignItems: 'center' },
  wideButton: { alignSelf: 'stretch', minHeight: 52 },
  picture: { alignItems: 'center', marginTop: 20 },
  monitor: { ...frame, backgroundColor: color.ivory, width: 216, height: 148, padding: 8, gap: 4, alignItems: 'center' },
  monitorLabel: { alignSelf: 'flex-start', fontFamily: ui, fontWeight: '900', fontSize: 10, color: color.muted },
  qr: { width: 90, height: 90, flexDirection: 'row', flexWrap: 'wrap', borderWidth: 2, borderColor: color.ink, padding: 4, backgroundColor: color.surface },
  qrCell: { width: '20%', height: '20%' },
  qrOn: { backgroundColor: color.ink },
  stand: { width: 74, height: 16, borderWidth: 2, borderColor: color.ink, borderTopWidth: 0, backgroundColor: '#e0ddd3' },
  boxes: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 4, marginTop: 4 },
  boxRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  dash: { fontFamily: mono, fontWeight: '700', fontSize: 16, color: color.muted, width: 10, textAlign: 'center' },
  box: { borderWidth: 2, borderColor: color.ink, backgroundColor: color.ivory, width: 58, minHeight: TOUCH, textAlign: 'center', fontFamily: mono, fontWeight: '700', fontSize: 17, color: color.ink, paddingHorizontal: 2 },
  boxWrong: { borderColor: color.alertText, backgroundColor: color.alertSoft },
  problem: { fontFamily: ui, fontWeight: '700', fontSize: 14, lineHeight: 22, color: color.alertText },
  problemPlain: { color: color.ink },
  checkCard: { ...frame, alignSelf: 'center', backgroundColor: color.ivory, paddingVertical: 14, paddingHorizontal: 18, alignItems: 'center', gap: 10, marginTop: 20, minWidth: 230 },
  checkLabel: { fontFamily: ui, fontWeight: '700', fontSize: 13, color: color.muted },
  checkBox: { borderWidth: 2, borderStyle: 'dashed', borderColor: color.ink, paddingHorizontal: 16, paddingVertical: 6 },
  askCode: { fontFamily: mono, fontWeight: '700', fontSize: 17, letterSpacing: 1, color: color.ink, textAlign: 'center' },
  checkCode: { fontFamily: mono, fontWeight: '700', fontSize: 36, letterSpacing: 4, color: color.ink },
  dots: { flexDirection: 'row', gap: 6 },
  dot: { width: 10, height: 10, transform: [{ rotate: '45deg' }], borderWidth: 1, borderColor: color.ink },
  tile: { ...frame, alignSelf: 'center', width: 86, height: 86, alignItems: 'center', justifyContent: 'center', transform: [{ rotate: '-4deg' }], marginTop: 16 },
  tileOk: { backgroundColor: color.mint },
  tileFail: { backgroundColor: color.alertSoft },
  screen: { width: 44, height: 30, borderWidth: 3, borderColor: color.ink, backgroundColor: color.ivory, alignItems: 'center', justifyContent: 'center' },
  screenInner: { width: 0, height: 0 },
  screenFoot: { width: 16, height: 4, backgroundColor: color.ink, marginTop: 2 },
});
