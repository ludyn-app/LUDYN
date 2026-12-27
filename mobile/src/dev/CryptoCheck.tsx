// Debug builds only (Settings shows it under __DEV__; scripts/check-release.mjs checks a release bundle has none of
// src/dev): runs flynn's four Noise_XXpsk2_25519_AESGCM_SHA256 vectors through the phone's Noise code with Android's
// JCA primitives (LinkCrypto.kt), the ones the phone really pairs with. The Node tests can only check node:crypto's.
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { androidPrimitives } from '../../modules/ludyn-android';
import { color, mono, ui } from '../look';
import { Button } from '../parts';
import { FLYNN_XXPSK2 } from './flynn-xxpsk2.ts';
import { fromFlynn, runVector } from './vectors.ts';

export function CryptoCheck() {
  const [result, setResult] = useState<string | null>(null);
  const run = () => {
    const p = androidPrimitives();
    if (!p) {
      setResult('No LudynAndroid module in this build.');
      return;
    }
    const failures = FLYNN_XXPSK2.map((v, i) => [i, runVector(p, fromFlynn(v))] as const).filter(([, why]) => why !== null);
    const passed = FLYNN_XXPSK2.length - failures.length;
    setResult([`JCA: ${passed} / ${FLYNN_XXPSK2.length} passed`, ...failures.map(([i, why]) => `#${i}: ${why}`)].join('\n'));
  };
  return (
    <View style={styles.box}>
      <Text style={styles.label}>開發用：加密自我檢查（flynn XXpsk2 向量，Android JCA）</Text>
      <Button testID="crypto-check" label="Run" onPress={run} />
      {result !== null && (
        <Text testID="crypto-check-result" style={styles.result} accessibilityLiveRegion="polite">
          {result}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: 2, borderStyle: 'dashed', borderColor: color.muted, padding: 12, gap: 10 },
  label: { fontFamily: ui, fontWeight: '700', fontSize: 13, color: color.muted },
  result: { fontFamily: mono, fontWeight: '700', fontSize: 14, color: color.ink },
});
