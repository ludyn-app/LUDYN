// Settings (設定): this phone's LUDYN, the computer it is paired with, and the notes on this phone. A build without a
// mailbox has no pairing and no button for it. With a mailbox, not paired: 「跟電腦配對」. Paired: the computer's name,
// when it was paired and last heard from, 「取消配對」 with its question, and how the notes are kept. 「開源授權」 opens
// the open source licences.
import { useState, type ComponentType } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { appInfo } from '../modules/ludyn-android';
import { clock, monthDay } from './notes';
import { color, frame, TOUCH, ui } from './look';
import { BottomSheet, Button, useInsets } from './parts';
import type { LinkState } from './link/link.ts';
import { pcWords, say, type Lang } from './words';

// Debug builds only: the crypto check. In a release bundle __DEV__ is false and Metro drops this require, so
// src/dev is not bundled (scripts/check-release.mjs checks).
const CryptoCheck: ComponentType | null = __DEV__ ? require('./dev/CryptoCheck').CryptoCheck : null;

export interface SettingsProps {
  lang: Lang;
  count: number;
  /** Null in a build without a mailbox. */
  link: LinkState | null;
  /** When the computer was last heard from (ISO); null when not yet. */
  heardAt: string | null;
  /** Unpairing: how many notes the end of the pairing would leave only on this phone. */
  unsent(): number;
  onUnpair(): void;
  onPair(): void;
  onBack(): void;
  onNotices(): void;
  onShareAll(): void;
}

export function Settings(props: SettingsProps) {
  const { lang } = props;
  const insets = useInsets();
  const info = appInfo();
  const version = info ? say(lang, 'ph.set.ver', { v: info.version, date: monthDay(new Date(info.updatedAt)) }) : null;
  const [asking, setAsking] = useState<number | null>(null);
  const paired = props.link?.step === 'paired' ? props.link : null;
  const pc = paired ? pcWords(lang, paired.deskName) : '';

  return (
    <View style={[styles.page, { paddingLeft: insets.left, paddingRight: insets.right }]}>
      <View style={[styles.bar, { paddingTop: insets.top }]}>
        <Pressable testID="back" accessibilityRole="button" accessibilityLabel={say(lang, 'ph.back')} onPress={props.onBack} style={styles.back}>
          <Text style={styles.backText}>‹ {say(lang, 'ph.back')}</Text>
        </Pressable>
        <Text style={styles.title} accessibilityRole="header">
          {say(lang, 'ph.set.title')}
        </Text>
      </View>
      <ScrollView contentContainerStyle={[styles.cards, { paddingBottom: 20 + insets.bottom }]}>
        <View style={styles.card}>
          <Text style={styles.h}>{say(lang, 'ph.set.app')}</Text>
          {version && <Text style={styles.big}>{version}</Text>}
          <Button testID="notices" label={say(lang, 'ph.set.notices')} onPress={props.onNotices} style={styles.shareAll} />
        </View>
        <View style={styles.card}>
          <Text style={styles.h}>{say(lang, 'ph.set.pc')}</Text>
          {paired ? (
            <>
              <Text style={styles.big}>{pc}</Text>
              {paired.pairedAt !== '' && (
                <Text style={styles.p}>{say(lang, 'ph.set.pcline', { date: monthDay(new Date(paired.pairedAt)), time: props.heardAt ? `${monthDay(new Date(props.heardAt))} ${clock(new Date(props.heardAt))}` : '—' })}</Text>
              )}
              <Text style={styles.p}>{paired.deskName ? say(lang, 'ph.ok.to', { pc: paired.deskName }) : say(lang, 'ph.ok.toany')}</Text>
              <Button testID="unpair" kind="danger" label={say(lang, 'pc.unpair')} onPress={() => setAsking(props.unsent())} style={styles.shareAll} />
            </>
          ) : (
            <>
              <Text style={styles.big}>{say(lang, 'ph.set.nopc')}</Text>
              <Text style={styles.p}>{say(lang, props.link ? 'ph.set.nopc.how' : 'ph.set.nopc.later')}</Text>
              {props.link && <Button testID="pair" kind="primary" label={say(lang, 'ph.pair.title')} onPress={props.onPair} style={styles.shareAll} />}
            </>
          )}
        </View>
        <View style={styles.card}>
          <Text style={styles.h}>{say(lang, 'ph.set.mine', { n: props.count })}</Text>
          {paired && <Text style={styles.p}>{say(lang, 'ph.set.data')}</Text>}
          <Text style={styles.p}>{say(lang, 'ph.out.how')}</Text>
          <Text style={styles.pInk}>{say(lang, paired ? 'ph.set.move.pc' : 'ph.set.move.solo')}</Text>
          <Button testID="share-all" label={say(lang, 'ph.out.all')} onPress={props.onShareAll} disabled={props.count === 0} style={styles.shareAll} />
        </View>
        {CryptoCheck && <CryptoCheck />}
      </ScrollView>
      {paired && asking !== null && (
        <BottomSheet onClose={() => setAsking(null)} closeLabel={say(lang, 'pc.keep')}>
          <Text style={styles.ask} accessibilityRole="header">
            {/* A computer with no name gets its own sentence, not 「電腦」 in quotes. */}
            {paired.deskName === ''
              ? say(lang, asking > 0 ? 'ph.set.unpair.ask.any' : 'ph.set.unpair.zero.any', { n: asking })
              : asking > 0
                ? say(lang, 'ph.set.unpair.ask', { pc, n: asking })
                : say(lang, 'ph.set.unpair.zero', { pc })}
          </Text>
          <View style={styles.askRow}>
            <Button testID="unpair-keep" label={say(lang, 'pc.keep')} kind="primary" onPress={() => setAsking(null)} />
            <Button
              testID="unpair-yes"
              label={say(lang, 'pc.unpair')}
              kind="danger"
              onPress={() => {
                setAsking(null);
                props.onUnpair();
              }}
            />
          </View>
        </BottomSheet>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.page },
  bar: { backgroundColor: color.petrol, borderBottomWidth: 3, borderBottomColor: color.ink, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 4, paddingRight: 16 },
  back: { minHeight: 56, minWidth: TOUCH, justifyContent: 'center', paddingHorizontal: 10 },
  backText: { fontFamily: ui, fontWeight: '900', fontSize: 15, color: color.ivory },
  title: { fontFamily: ui, fontWeight: '900', fontSize: 18, color: color.ivory },
  cards: { padding: 14, gap: 16 },
  card: { ...frame, backgroundColor: color.ivory, padding: 14, gap: 8, marginRight: 3 },
  h: { fontFamily: ui, fontWeight: '900', fontSize: 14, color: color.muted },
  big: { fontFamily: ui, fontWeight: '900', fontSize: 17, color: color.ink },
  p: { fontFamily: ui, fontWeight: '500', fontSize: 14, lineHeight: 22, color: color.muted },
  pInk: { fontFamily: ui, fontWeight: '500', fontSize: 14, lineHeight: 22, color: color.ink },
  shareAll: { alignSelf: 'flex-start', marginTop: 4 },
  ask: { fontFamily: ui, fontWeight: '700', fontSize: 15, lineHeight: 23, color: color.ink },
  askRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
});
