import { useState, useRef, useCallback, useEffect } from 'react';
import { Phone, PhoneOff, Copy, Check, Radio, Activity, AlertCircle } from 'lucide-react';
import type { VitalSignsResult } from '@/modules/vital-signs/VitalSignsProcessor';
import { COLOR, RADIUS, SPACE, TYPE } from '@/design/tokens';
import { createLogger } from '@/utils/logger';
import { ICE_SERVERS } from '@/config/webrtc';

const log = createLogger('WebrtcCallWidget');

export interface VitalsTelemetryPacket {
  type: 'vitals_packet' | 'ping' | 'pong';
  timestamp: number;
  data?: {
    heartRate?: number | null;
    spo2?: number | null;
    systolic?: number | null;
    diastolic?: number | null;
    arrhythmiaStatus?: string;
    signalQuality?: number;
    experimental?: boolean;
  };
}

interface WebrtcCallWidgetProps {
  vitals?: VitalSignsResult | null;
}

const surfaceStyle = {
  background: `color-mix(in oklch, ${COLOR.surface.css} 60%, transparent)`,
  border: `1px solid color-mix(in oklch, ${COLOR.border.css} 20%, transparent)`,
  borderRadius: RADIUS.md,
} as const;

export function WebrtcCallWidget({ vitals }: WebrtcCallWidgetProps) {
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dataChannelRef = useRef<RTCDataChannel | null>(null);
  const gatheringTimerRef = useRef<number | null>(null);
  const pingIntervalRef = useRef<number | null>(null);

  const [connectionState, setConnectionState] = useState<RTCPeerConnectionState>('new');
  const [dataChannelState, setDataChannelState] = useState<RTCDataChannelState>('closed');
  const [localSdp, setLocalSdp] = useState('');
  const [remoteInput, setRemoteInput] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [remoteVitals, setRemoteVitals] = useState<VitalsTelemetryPacket['data'] | null>(null);

  const cleanup = useCallback(() => {
    if (gatheringTimerRef.current) {
      window.clearTimeout(gatheringTimerRef.current);
      gatheringTimerRef.current = null;
    }
    if (pingIntervalRef.current) {
      window.clearInterval(pingIntervalRef.current);
      pingIntervalRef.current = null;
    }
    if (dataChannelRef.current) {
      dataChannelRef.current.close();
      dataChannelRef.current = null;
    }
    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    setConnectionState('new');
    setDataChannelState('closed');
    setLocalSdp('');
    setError('');
    setLatencyMs(null);
    setRemoteVitals(null);
  }, []);

  useEffect(() => {
    return () => { cleanup(); };
  }, [cleanup]);

  const setupDataChannel = useCallback((channel: RTCDataChannel) => {
    dataChannelRef.current = channel;
    channel.onopen = () => {
      setDataChannelState('open');
      log.info('DataChannel vitals opened');
      pingIntervalRef.current = window.setInterval(() => {
        if (channel.readyState === 'open') {
          const pingPacket: VitalsTelemetryPacket = { type: 'ping', timestamp: performance.now() };
          try { channel.send(JSON.stringify(pingPacket)); } catch (e) { log.debug('DataChannel ping failed:', e); }
        }
      }, 3000);
    };
    channel.onclose = () => {
      setDataChannelState('closed');
      if (pingIntervalRef.current) { window.clearInterval(pingIntervalRef.current); pingIntervalRef.current = null; }
    };
    channel.onerror = (e) => { log.warn('DataChannel error:', e); };
    channel.onmessage = (event) => {
      try {
        const packet = JSON.parse(event.data) as VitalsTelemetryPacket;
        if (packet.type === 'ping') {
          const pongPacket: VitalsTelemetryPacket = { type: 'pong', timestamp: packet.timestamp };
          if (channel.readyState === 'open') channel.send(JSON.stringify(pongPacket));
        } else if (packet.type === 'pong') {
          setLatencyMs(Math.round(performance.now() - packet.timestamp));
        } else if (packet.type === 'vitals_packet' && packet.data) {
          setRemoteVitals(packet.data);
        }
      } catch (err) { log.debug('Invalid DataChannel message received:', err); }
    };
  }, []);

  useEffect(() => {
    if (vitals && dataChannelRef.current?.readyState === 'open') {
      const packet: VitalsTelemetryPacket = {
        type: 'vitals_packet',
        timestamp: Date.now(),
        data: {
          heartRate: vitals.heartRate.value,
          spo2: vitals.spo2.value,
          systolic: vitals.bloodPressure.value?.systolic,
          diastolic: vitals.bloodPressure.value?.diastolic,
          arrhythmiaStatus: vitals.arrhythmia.value?.status,
          signalQuality: vitals.signalQuality,
          experimental: true,
        },
      };
      try { dataChannelRef.current.send(JSON.stringify(packet)); } catch (e) { log.debug('DataChannel send failed:', e); }
    }
  }, [vitals]);

  const startCall = useCallback(async () => {
    cleanup();
    setError('');
    try {
      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      pcRef.current = pc;
      pc.onconnectionstatechange = () => setConnectionState(pc.connectionState);
      pc.oniceconnectionstatechange = () => setConnectionState(pc.connectionState);
      pc.onicegatheringstatechange = () => {
        if (pc.iceGatheringState === 'complete' && pc.localDescription) {
          setLocalSdp(JSON.stringify(pc.localDescription));
        }
      };
      pc.ondatachannel = (e) => { setupDataChannel(e.channel); };
      const dc = pc.createDataChannel('vitals', { ordered: true });
      setupDataChannel(dc);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      gatheringTimerRef.current = window.setTimeout(() => {
        if (pc.localDescription) setLocalSdp(JSON.stringify(pc.localDescription));
      }, 1500);
    } catch (err) {
      setError(String(err));
      log.error('Failed to create WebRTC offer:', err);
    }
  }, [cleanup, setupDataChannel]);

  const acceptCall = useCallback(async () => {
    if (!remoteInput.trim()) return;
    setError('');
    try {
      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      pcRef.current = pc;
      pc.onconnectionstatechange = () => setConnectionState(pc.connectionState);
      pc.oniceconnectionstatechange = () => setConnectionState(pc.connectionState);
      pc.ondatachannel = (e) => { setupDataChannel(e.channel); };
      const desc = JSON.parse(remoteInput.trim()) as RTCSessionDescriptionInit;
      await pc.setRemoteDescription(desc);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      pc.onicegatheringstatechange = () => {
        if (pc.iceGatheringState === 'complete' && pc.localDescription) {
          setLocalSdp(JSON.stringify(pc.localDescription));
        }
      };
      gatheringTimerRef.current = window.setTimeout(() => {
        if (pc.localDescription) setLocalSdp(JSON.stringify(pc.localDescription));
      }, 1500);
    } catch (err) {
      setError(`Error al procesar SDP remoto: ${String(err)}`);
      log.error('Failed to accept WebRTC call:', err);
    }
  }, [remoteInput, setupDataChannel]);

  const copySdp = useCallback(() => {
    navigator.clipboard.writeText(localSdp).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }).catch((err) => {
      setError(`No se pudo copiar al portapapeles: ${String(err)}`);
    });
  }, [localSdp]);

  const isIdle = connectionState === 'new' || connectionState === 'closed' || connectionState === 'failed' || connectionState === 'disconnected';
  const isConnected = connectionState === 'connected';

  const statusColor = isConnected ? COLOR.success.css : connectionState === 'connecting' ? COLOR.warning.css : connectionState === 'failed' ? COLOR.danger.css : COLOR.textDim.css;
  const statusBg = isConnected ? `color-mix(in oklch, ${COLOR.success.css} 15%, transparent)` : connectionState === 'connecting' ? `color-mix(in oklch, ${COLOR.warning.css} 15%, transparent)` : connectionState === 'failed' ? `color-mix(in oklch, ${COLOR.danger.css} 15%, transparent)` : `color-mix(in oklch, ${COLOR.textDim.css} 10%, transparent)`;

  return (
    <div style={{ ...surfaceStyle, padding: SPACE.md }}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <Radio className={`w-3.5 h-3.5 ${isConnected ? 'animate-pulse' : ''}`} style={{ color: statusColor }} />
          <span style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: COLOR.textSecondary.css, fontWeight: 600 }}>
            Telemedicina P2P
          </span>
        </div>
        <div className="flex items-center gap-2">
          {latencyMs !== null && (
            <span style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: COLOR.textDim.css }}>
              {latencyMs} ms
            </span>
          )}
          <span
            className="px-1.5 py-0.5 rounded font-bold uppercase"
            style={{
              fontSize: TYPE.MICRO,
              fontFamily: 'var(--font-mono)',
              color: statusColor,
              background: statusBg,
              border: `1px solid color-mix(in oklch, ${statusColor} 30%, transparent)`,
              letterSpacing: '0.06em',
            }}
          >
            {connectionState}
          </span>
        </div>
      </div>

      {!isConnected && connectionState !== 'connecting' && (
        <button
          onClick={startCall}
          disabled={!isIdle}
          className="w-full py-2 rounded-lg font-bold flex items-center justify-center gap-1.5 disabled:opacity-50 transition-all active:scale-[0.99]"
          style={{
            fontSize: TYPE.MICRO,
            fontFamily: 'var(--font-mono)',
            color: COLOR.success.css,
            background: `color-mix(in oklch, ${COLOR.success.css} 15%, transparent)`,
            border: `1px solid color-mix(in oklch, ${COLOR.success.css} 30%, transparent)`,
          }}
        >
          <Phone className="w-3.5 h-3.5" />
          {isIdle ? 'CREAR OFERTA P2P (Iniciador)' : 'RECONECTAR'}
        </button>
      )}

      {localSdp && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: COLOR.textDim.css }}>
              SDP Local (copiar y enviar):
            </span>
            <button
              onClick={copySdp}
              className="flex items-center gap-1 font-semibold px-2 py-0.5 rounded"
              style={{
                fontSize: TYPE.MICRO,
                fontFamily: 'var(--font-mono)',
                color: COLOR.success.css,
                background: `color-mix(in oklch, ${COLOR.success.css} 10%, transparent)`,
                border: `1px solid color-mix(in oklch, ${COLOR.success.css} 20%, transparent)`,
              }}
            >
              {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
              {copied ? 'Copiado' : 'Copiar'}
            </button>
          </div>
          <pre
            style={{
              fontSize: TYPE.MICRO,
              fontFamily: 'var(--font-mono)',
              color: COLOR.textDim.css,
              background: COLOR.bg.css,
              borderRadius: RADIUS.sm,
              padding: SPACE.sm,
              maxHeight: 120,
              overflowY: 'auto',
              wordBreak: 'break-all',
              userSelect: 'all',
              border: `1px solid color-mix(in oklch, ${COLOR.border.css} 15%, transparent)`,
              margin: 0,
            }}
          >
            {localSdp}
          </pre>
        </div>
      )}

      {isIdle && !localSdp && (
        <div className="space-y-1.5">
          <textarea
            value={remoteInput}
            onChange={(e) => setRemoteInput(e.target.value)}
            placeholder="Pega el SDP remoto del otro dispositivo aquí..."
            className="w-full rounded-lg p-2 font-mono resize-none focus:outline-none"
            style={{
              fontSize: TYPE.MICRO,
              fontFamily: 'var(--font-mono)',
              color: COLOR.textPrimary.css,
              background: COLOR.bg.css,
              border: `1px solid color-mix(in oklch, ${COLOR.border.css} 20%, transparent)`,
              height: 56,
            }}
          />
          <button
            onClick={acceptCall}
            disabled={!remoteInput.trim()}
            className="w-full py-1.5 rounded-lg font-bold flex items-center justify-center gap-1 transition-all disabled:opacity-30 active:scale-[0.99]"
            style={{
              fontSize: TYPE.MICRO,
              fontFamily: 'var(--font-mono)',
              color: COLOR.success.css,
              background: `color-mix(in oklch, ${COLOR.success.css} 10%, transparent)`,
              border: `1px solid color-mix(in oklch, ${COLOR.success.css} 20%, transparent)`,
            }}
          >
            <Activity className="w-3 h-3" />
            RESPONDER (Crear Answer)
          </button>
        </div>
      )}

      {isConnected && (
        <div
          className="space-y-2 rounded-lg"
          style={{
            padding: SPACE.md,
            background: `color-mix(in oklch, ${COLOR.success.css} 8%, transparent)`,
            border: `1px solid color-mix(in oklch, ${COLOR.success.css} 20%, transparent)`,
          }}
        >
          <div className="flex items-center justify-between">
            <span style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: COLOR.success.css, fontWeight: 600 }} className="flex items-center gap-1">
              <Activity className="w-3 h-3" />
              Canal de telemetría activo ({dataChannelState})
            </span>
            <button
              onClick={cleanup}
              className="flex items-center gap-1 px-2 py-0.5 rounded"
              style={{
                fontSize: TYPE.MICRO,
                fontFamily: 'var(--font-mono)',
                color: COLOR.danger.css,
                background: `color-mix(in oklch, ${COLOR.danger.css} 10%, transparent)`,
                border: `1px solid color-mix(in oklch, ${COLOR.danger.css} 20%, transparent)`,
              }}
            >
              <PhoneOff className="w-3 h-3" />
              Finalizar
            </button>
          </div>

          {remoteVitals && (
            <div className="grid grid-cols-3 gap-1.5 pt-1">
              {[
                { label: 'FC Remota', value: remoteVitals.heartRate, unit: 'BPM', color: COLOR.signalTrace.css },
                { label: 'SpO₂ Remoto ·EXP', value: remoteVitals.spo2, unit: '%', color: COLOR.alarmLow.css },
                { label: 'PA Remota ·EXP', value: remoteVitals.systolic ? `${remoteVitals.systolic}/${remoteVitals.diastolic}` : '--', unit: '', color: COLOR.alarmMedium.css },
              ].map((item) => (
                <div
                  key={item.label}
                  className="p-1.5 rounded text-center"
                  style={{
                    background: `color-mix(in oklch, ${COLOR.bg.css} 60%, transparent)`,
                    border: `1px solid color-mix(in oklch, ${COLOR.border.css} 15%, transparent)`,
                  }}
                >
                  <div style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: COLOR.textDim.css, textTransform: 'uppercase' }}>
                    {item.label}
                  </div>
                  <div style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', fontWeight: 700, color: item.color }}>
                    {item.value ?? '--'}{item.unit}
                  </div>
                </div>
              ))}
            </div>
          )}
          <p style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: COLOR.textDim.css, lineHeight: 1.4, margin: 0 }}>
            ·EXP = estimación experimental de bienestar (cámara), no medición clínica.
          </p>
        </div>
      )}

      {error && (
        <div
          className="flex items-center gap-1.5 p-2 rounded"
          style={{
            background: `color-mix(in oklch, ${COLOR.danger.css} 10%, transparent)`,
            border: `1px solid color-mix(in oklch, ${COLOR.danger.css} 20%, transparent)`,
            color: COLOR.danger.css,
          }}
        >
          <AlertCircle className="w-3 h-3 shrink-0" />
          <span style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)' }}>{error}</span>
        </div>
      )}
    </div>
  );
}
