import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import { QR_QUIET_ZONE, qrModulesToPath } from './qrPath';

type Props = { value: string; size?: number; accessibilityLabel?: string };

/** QR code rendered as one SVG path on a white background with a quiet zone. */
const QrCodeView: React.FC<Props> = ({ value, size = 240, accessibilityLabel }) => {
  const { path, count } = useMemo(() => {
    // Loaded on first use: only the Wi-Fi share sheet draws a QR code, so other
    // entries' detail screens never pay for the encoder.
    const QRCode = require('qrcode') as typeof import('qrcode');
    const qr = QRCode.create(value, { errorCorrectionLevel: 'M' });
    return {
      path: qrModulesToPath(qr.modules),
      count: qr.modules.size + QR_QUIET_ZONE * 2,
    };
  }, [value]);

  return (
    <View
      style={[styles.box, { width: size, height: size }]}
      accessible
      accessibilityRole="image"
      accessibilityLabel={accessibilityLabel ?? 'QR code'}
    >
      <Svg width={size} height={size} viewBox={`0 0 ${count} ${count}`}>
        <Rect x={0} y={0} width={count} height={count} fill="#ffffff" />
        <Path d={path} fill="#000000" />
      </Svg>
    </View>
  );
};

export default React.memo(QrCodeView);

const styles = StyleSheet.create({
  box: { backgroundColor: '#ffffff', borderRadius: 12, overflow: 'hidden' },
});
