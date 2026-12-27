// Open source licences (開源授權), from Settings: every component the release build packs, with its licence; tapping
// one opens its texts. The list is assets/notices.json, which scripts/make-notices.mjs writes from the build and
// scripts/check-release.mjs checks against it.
import { useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { color, frame, mono, TOUCH, ui } from './look';
import { useInsets } from './parts';
import { say, type Lang, type WordKey } from './words';

interface Note {
  word: 'upstream' | 'nearTag' | 'npm' | 'inside' | 'maybe' | 'apache';
  pkg?: string;
}
interface Component {
  name: string;
  version: string;
  kind: string;
  license: string;
  texts: number[];
  notes?: Note[];
}
const notices: { components: Component[]; texts: string[] } = require('../assets/notices.json');

const NOTE_WORDS: Record<Note['word'], WordKey> = { upstream: 'ph.lic.upstream', nearTag: 'ph.lic.nearTag', npm: 'ph.lic.npm', inside: 'ph.lic.inside', maybe: 'ph.lic.maybe', apache: 'ph.lic.apache' };

export function Notices(props: { lang: Lang; onBack(): void }) {
  const { lang } = props;
  const insets = useInsets();
  const [open, setOpen] = useState<string | null>(null);

  return (
    <View style={[styles.page, { paddingLeft: insets.left, paddingRight: insets.right }]}>
      <View style={[styles.bar, { paddingTop: insets.top }]}>
        <Pressable testID="back" accessibilityRole="button" accessibilityLabel={say(lang, 'ph.back')} onPress={props.onBack} style={styles.back}>
          <Text style={styles.backText}>‹ {say(lang, 'ph.back')}</Text>
        </Pressable>
        <Text style={styles.title} accessibilityRole="header">
          {say(lang, 'ph.set.notices')}
        </Text>
      </View>
      <FlatList
        testID="notices"
        data={notices.components}
        keyExtractor={(one) => `${one.kind}:${one.name}@${one.version}`}
        contentContainerStyle={[styles.list, { paddingBottom: 20 + insets.bottom }]}
        ListHeaderComponent={<Text style={styles.how}>{say(lang, 'ph.lic.how')}</Text>}
        renderItem={({ item }) => {
          const id = `${item.kind}:${item.name}@${item.version}`;
          const shown = open === id;
          return (
            <View style={styles.card}>
              <Pressable
                testID={`notice-${item.name}`}
                accessibilityRole="button"
                accessibilityState={{ expanded: shown }}
                onPress={() => setOpen(shown ? null : id)}
                style={styles.row}
              >
                <View style={styles.rowText}>
                  <Text style={styles.name}>{item.name}</Text>
                  <Text style={styles.meta}>
                    {item.version} · {item.license}
                  </Text>
                </View>
                <Text style={styles.chevron}>{shown ? '−' : '+'}</Text>
              </Pressable>
              {shown && (
                <View style={styles.body}>
                  {(item.notes ?? []).map((note) => (
                    <Text key={note.word} style={styles.note}>
                      {say(lang, NOTE_WORDS[note.word], { pkg: note.pkg ?? '' })}
                    </Text>
                  ))}
                  {item.texts.map((at) => (
                    <Text key={at} style={styles.text} selectable>
                      {notices.texts[at]}
                    </Text>
                  ))}
                </View>
              )}
            </View>
          );
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.page },
  bar: { backgroundColor: color.petrol, borderBottomWidth: 3, borderBottomColor: color.ink, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 4, paddingRight: 16 },
  back: { minHeight: 56, minWidth: TOUCH, justifyContent: 'center', paddingHorizontal: 10 },
  backText: { fontFamily: ui, fontWeight: '900', fontSize: 15, color: color.ivory },
  title: { fontFamily: ui, fontWeight: '900', fontSize: 18, color: color.ivory },
  list: { padding: 14, gap: 10 },
  how: { fontFamily: ui, fontWeight: '500', fontSize: 14, lineHeight: 22, color: color.muted, marginBottom: 4 },
  card: { ...frame, backgroundColor: color.ivory, marginRight: 3 },
  row: { minHeight: TOUCH + 8, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 8, gap: 10 },
  rowText: { flex: 1, gap: 2 },
  name: { fontFamily: ui, fontWeight: '900', fontSize: 15, color: color.ink },
  meta: { fontFamily: ui, fontWeight: '500', fontSize: 13, color: color.muted },
  chevron: { fontFamily: ui, fontWeight: '900', fontSize: 20, color: color.ink, width: 20, textAlign: 'center' },
  body: { borderTopWidth: 2, borderTopColor: color.ink, padding: 14, gap: 12 },
  note: { fontFamily: ui, fontWeight: '700', fontSize: 13, lineHeight: 20, color: color.warmText, backgroundColor: color.warmSoft, padding: 8 },
  text: { fontFamily: mono, fontSize: 11, lineHeight: 16, color: color.ink },
});
