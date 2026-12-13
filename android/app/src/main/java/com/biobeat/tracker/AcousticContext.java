package com.biobeat.tracker;

import android.content.Context;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.SystemClock;
import com.getcapacitor.JSObject;
import java.util.Arrays;

/** Local, foreground acoustic context. PCM is never persisted or sent over the bridge. */
final class AcousticContext {
    private static final int RATE = 16000;
    private final AudioRecord recorder;
    private final int source;
    private volatile boolean running;
    private volatile JSObject latest;
    private Thread worker;
    private double lowPass, dc, slowRms = -1;
    AcousticContext(Context context) {
        AudioManager manager=(AudioManager)context.getSystemService(Context.AUDIO_SERVICE);
        boolean raw=manager!=null && "true".equalsIgnoreCase(manager.getProperty(AudioManager.PROPERTY_SUPPORT_AUDIO_SOURCE_UNPROCESSED));
        source=raw?MediaRecorder.AudioSource.UNPROCESSED:MediaRecorder.AudioSource.VOICE_RECOGNITION;
        int size=AudioRecord.getMinBufferSize(RATE,AudioFormat.CHANNEL_IN_MONO,AudioFormat.ENCODING_PCM_16BIT);
        if(size<=0)throw new IllegalStateException("Formato de audio no disponible");
        recorder=new AudioRecord.Builder().setAudioSource(source)
            .setAudioFormat(new AudioFormat.Builder().setSampleRate(RATE).setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(AudioFormat.CHANNEL_IN_MONO).build())
            .setBufferSizeInBytes(Math.max(size,6400)).build();
        if(recorder.getState()!=AudioRecord.STATE_INITIALIZED){recorder.release();throw new IllegalStateException("Micrófono no inicializado");}
    }
    void start(){
        try{recorder.startRecording();if(recorder.getRecordingState()!=AudioRecord.RECORDSTATE_RECORDING)throw new IllegalStateException("Micrófono no activo");}
        catch(RuntimeException e){recorder.release();throw e;}
        running=true;
        worker=new Thread(this::capture,"BioBeat-Acoustic");worker.start();
    }
    private void capture(){
        short[] pcm=new short[1600]; // 100ms, non-overlapping windows
        try{
            while(running){
                int n=recorder.read(pcm,0,pcm.length,AudioRecord.READ_BLOCKING);
                if(n<=0)break;
                double power=0,bandPower=0,peak=0;int clipped=0;
                for(int i=0;i<n;i++){
                    double x=pcm[i]/32768.0;
                    dc+=0.0078*(x-dc); // high-pass approx. 20 Hz
                    double high=x-dc;
                    lowPass+=0.0572*(high-lowPass); // low-pass approx. 150 Hz
                    power+=high*high;bandPower+=lowPass*lowPass;
                    peak=Math.max(peak,Math.abs(x));if(Math.abs(x)>0.98)clipped++;
                }
                double rms=Math.sqrt(power/n), low=Math.sqrt(bandPower/n);
                boolean ready=slowRms>=0;
                double transientRatio=ready?rms/Math.max(0.0001,slowRms):1;
                slowRms=ready?0.95*slowRms+0.05*rms:rms;
                if(running)latest=new JSObject().put("elapsedMs",SystemClock.elapsedRealtimeNanos()/1e6)
                    .put("rmsDbfs",20*Math.log10(Math.max(1e-7,rms)))
                    .put("lowBandFraction",Math.min(1,low*low/Math.max(1e-12,rms*rms)))
                    .put("transientRatio",Math.min(100,transientRatio))
                    .put("clipFraction",(double)clipped/n).put("peak",peak)
                    .put("source",source==MediaRecorder.AudioSource.UNPROCESSED?"unprocessed":"voice-recognition")
                    .put("clock","received-elapsed");
                Arrays.fill(pcm,(short)0);
            }
        }catch(RuntimeException ignored){}
        finally{Arrays.fill(pcm,(short)0);running=false;latest=null;try{recorder.stop();}catch(RuntimeException ignored){}recorder.release();}
    }
    JSObject snapshot(){JSObject value=latest;return running?value:null;}
    void stop(){running=false;latest=null;try{recorder.stop();}catch(RuntimeException ignored){}}
}
