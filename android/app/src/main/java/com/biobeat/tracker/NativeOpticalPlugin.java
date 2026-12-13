package com.biobeat.tracker;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.graphics.ImageFormat;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.CaptureResult;
import android.hardware.camera2.TotalCaptureResult;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.Image;
import android.media.ImageReader;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Range;
import android.util.Size;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.ByteBuffer;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

/** Foreground, bounded acquisition qualification. No vital estimates or biometric templates. */
@CapacitorPlugin(name = "NativeOptical")
public class NativeOpticalPlugin extends Plugin {
    private static final int MAX_FRAMES = 100;
    private static final long CAPTURE_MS = 3000;
    private static final long OPEN_TIMEOUT_MS = 5000;
    private final Object guard = new Object();
    private Probe active;
    private volatile boolean paused = false;

    private CameraManager cameras() {
        return (CameraManager) getContext().getSystemService(Context.CAMERA_SERVICE);
    }

    private boolean permission() {
        return getContext().checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
    }

    @PluginMethod
    public void inventory(PluginCall call) {
        try {
            CameraManager manager = cameras();
            JSArray entries = new JSArray();
            for (String id : manager.getCameraIdList()) {
                CameraCharacteristics c = manager.getCameraCharacteristics(id);
                JSObject entry = new JSObject();
                entry.put("id", id);
                entry.put("facing", c.get(CameraCharacteristics.LENS_FACING));
                entry.put("hardwareLevel", c.get(CameraCharacteristics.INFO_SUPPORTED_HARDWARE_LEVEL));
                entry.put("timestampSource", c.get(CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE));
                entry.put("focusCalibration", c.get(CameraCharacteristics.LENS_INFO_FOCUS_DISTANCE_CALIBRATION));
                entry.put("minimumFocusDistance", c.get(CameraCharacteristics.LENS_INFO_MINIMUM_FOCUS_DISTANCE));
                entry.put("flash", Boolean.TRUE.equals(c.get(CameraCharacteristics.FLASH_INFO_AVAILABLE)));
                entry.put("aeLock", Boolean.TRUE.equals(c.get(CameraCharacteristics.CONTROL_AE_LOCK_AVAILABLE)));
                entry.put("awbLock", Boolean.TRUE.equals(c.get(CameraCharacteristics.CONTROL_AWB_LOCK_AVAILABLE)));
                entry.put("raw", capability(c, CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES_RAW));
                entry.put("manualSensor", capability(c, CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES_MANUAL_SENSOR));
                entry.put("fixed30", fixed30(c));
                Range<Integer> iso = c.get(CameraCharacteristics.SENSOR_INFO_SENSITIVITY_RANGE);
                if (iso != null) { entry.put("isoMin", iso.getLower()); entry.put("isoMax", iso.getUpper()); }
                if (Build.VERSION.SDK_INT >= 28) {
                    JSArray ids = new JSArray();
                    for (String physical : c.getPhysicalCameraIds()) ids.put(physical);
                    entry.put("physicalIds", ids);
                }
                entries.put(entry);
            }
            JSArray concurrent = new JSArray();
            if (Build.VERSION.SDK_INT >= 30) {
                for (java.util.Set<String> set : manager.getConcurrentCameraIds()) {
                    JSArray ids = new JSArray();
                    for (String id : set) ids.put(id);
                    concurrent.put(ids);
                }
            }
            SensorManager sm = (SensorManager) getContext().getSystemService(Context.SENSOR_SERVICE);
            JSArray sensors = new JSArray();
            for (int type : new int[]{Sensor.TYPE_ACCELEROMETER, Sensor.TYPE_GYROSCOPE, Sensor.TYPE_LIGHT, Sensor.TYPE_PROXIMITY}) {
                Sensor s = sm.getDefaultSensor(type);
                if (s != null) sensors.put(new JSObject().put("type", type).put("name", s.getName()).put("minDelayUs", s.getMinDelay()));
            }
            call.resolve(new JSObject().put("model", Build.MODEL).put("cameras", entries)
                .put("concurrentCameraSets", concurrent).put("sensors", sensors)
                .put("cameraPermission", permission())
                .put("fingerprintPresent", getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_FINGERPRINT)));
        } catch (Exception e) { call.reject("No se pudo consultar Camera2: " + e.getMessage()); }
    }

    private static boolean capability(CameraCharacteristics c, int desired) {
        int[] a = c.get(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES);
        if (a != null) for (int item : a) if (item == desired) return true;
        return false;
    }
    private static boolean fixed30(CameraCharacteristics c) {
        Range<Integer>[] ranges = c.get(CameraCharacteristics.CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES);
        if (ranges != null) for (Range<Integer> r : ranges) if (r.getLower() == 30 && r.getUpper() == 30) return true;
        return false;
    }
    private static Size chooseSize(CameraCharacteristics c) {
        StreamConfigurationMap map = c.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
        Size[] sizes = map == null ? null : map.getOutputSizes(ImageFormat.YUV_420_888);
        Size best = null;
        if (sizes != null) for (Size s : sizes) {
            if (s.getWidth() > 640 || s.getHeight() > 480) continue;
            if (best == null || s.getWidth() * s.getHeight() > best.getWidth() * best.getHeight()) best = s;
        }
        return best;
    }
    private boolean tooHot() {
        Intent battery = getContext().registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        if (battery != null && battery.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0) >= 420) return true;
        PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        return Build.VERSION.SDK_INT >= 29 && pm != null &&
            pm.getCurrentThermalStatus() >= PowerManager.THERMAL_STATUS_MODERATE;
    }

    @PluginMethod
    public void probe(PluginCall call) {
        if (!permission()) { call.reject("Falta permiso de cámara."); return; }
        if (paused || tooHot()) { call.reject("Prueba no iniciada: aplicación en pausa o temperatura elevada."); return; }
        String id = call.getString("cameraId");
        boolean torch = Boolean.TRUE.equals(call.getBoolean("torch", false));
        try {
            CameraManager cm = cameras();
            boolean publicId = false;
            for (String candidate : cm.getCameraIdList()) if (candidate.equals(id)) publicId = true;
            if (!publicId) { call.reject("La cámara no es accesible por la API pública."); return; }
            CameraCharacteristics c = cm.getCameraCharacteristics(id);
            Size size = chooseSize(c);
            if (size == null) { call.reject("No hay salida YUV compatible con el presupuesto de prueba."); return; }
            if (torch && !Boolean.TRUE.equals(c.get(CameraCharacteristics.FLASH_INFO_AVAILABLE))) {
                call.reject("La cámara seleccionada no dispone de flash."); return;
            }
            synchronized (guard) {
                if (paused || active != null) { call.reject("Ya existe una prueba activa o la aplicación está en pausa."); return; }
                active = new Probe(call, cm, id, c, size, torch);
                active.begin();
            }
        } catch (Exception e) { call.reject("No se pudo iniciar Camera2: " + e.getMessage()); }
    }

    @PluginMethod public void cancel(PluginCall call) { cancelActive("cancelled"); call.resolve(); }
    @Override protected void handleOnPause() { paused = true; cancelActive("paused"); super.handleOnPause(); }
    @Override protected void handleOnResume() { paused = false; super.handleOnResume(); }
    @Override protected void handleOnDestroy() { paused = true; cancelActive("destroyed"); super.handleOnDestroy(); }
    private void cancelActive(String reason) {
        synchronized (guard) { if (active != null) { Probe p = active; p.handler.post(() -> p.finish(reason)); } }
    }

    private final class Probe implements SensorEventListener {
        final PluginCall call;
        final CameraManager cm;
        final String id;
        final CameraCharacteristics characteristics;
        final Size size;
        final boolean torch;
        final HandlerThread thread = new HandlerThread("BioBeat-Camera2-probe");
        final Handler handler;
        final SensorManager sm = (SensorManager) getContext().getSystemService(Context.SENSOR_SERVICE);
        final JSArray frames = new JSArray();
        final Map<Long, JSObject> metadata = new HashMap<>();
        final Map<Integer, JSObject> sensorStats = new HashMap<>();
        CameraDevice device;
        CameraCaptureSession session;
        ImageReader reader;
        CaptureRequest.Builder request;
        boolean done, requestedLock, opening;
        long firstTimestamp, lastTimestamp;
        int count, gaps, resultCount, confirmedLocks;
        long started;
        final Runnable openTimeout = () -> finish("open_timeout");
        final Runnable captureTimeout = () -> finish("complete");
        final Runnable thermalCheck = new Runnable() {
            @Override public void run() {
                if (done) return;
                if (tooHot()) finish("thermal_limit");
                else handler.postDelayed(this, 500);
            }
        };
        Probe(PluginCall call, CameraManager cm, String id, CameraCharacteristics c, Size size, boolean torch) {
            this.call=call; this.cm=cm; this.id=id; this.characteristics=c; this.size=size; this.torch=torch;
            thread.start();
            handler=new Handler(thread.getLooper());
        }
        void begin() {
            handler.post(() -> {
                if (done) return;
                started=SystemClock.elapsedRealtimeNanos();
                try {
                    reader=ImageReader.newInstance(size.getWidth(),size.getHeight(),ImageFormat.YUV_420_888,3);
                    reader.setOnImageAvailableListener(this::onImage,handler);
                    for (int type : new int[]{Sensor.TYPE_ACCELEROMETER,Sensor.TYPE_GYROSCOPE,Sensor.TYPE_LIGHT,Sensor.TYPE_PROXIMITY}) {
                        Sensor s=sm.getDefaultSensor(type);
                        if(s!=null && sm.registerListener(this,s,20000,0,handler)) sensorStats.put(type,new JSObject().put("type",type).put("name",s.getName()).put("count",0));
                    }
                    opening=true;
                    cm.openCamera(id,new CameraDevice.StateCallback(){
                        @Override public void onOpened(CameraDevice camera){
                            opening=false;
                            if(done){camera.close();release();thread.quitSafely();return;}
                            device=camera;
                            configure();
                        }
                        @Override public void onDisconnected(CameraDevice camera){opening=false;camera.close();if(done){release();thread.quitSafely();}else finish("disconnected");}
                        @Override public void onError(CameraDevice camera,int error){opening=false;camera.close();if(done){release();thread.quitSafely();}else finish("camera_error_"+error);}
                    },handler);
                    handler.postDelayed(openTimeout,OPEN_TIMEOUT_MS);
                    handler.postDelayed(thermalCheck,500);
                } catch (Exception e){ opening=false;finish("open_failed"); }
            });
        }
        void configure(){
            try {
                device.createCaptureSession(Collections.singletonList(reader.getSurface()),new CameraCaptureSession.StateCallback(){
                    @Override public void onConfigured(CameraCaptureSession configured){
                        if(done){configured.close();return;}
                        session=configured;
                        try{
                            request=device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
                            request.addTarget(reader.getSurface());
                            request.set(CaptureRequest.CONTROL_AE_MODE,CaptureRequest.CONTROL_AE_MODE_ON);
                            request.set(CaptureRequest.CONTROL_AWB_MODE,CaptureRequest.CONTROL_AWB_MODE_AUTO);
                            if(fixed30(characteristics)) request.set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE,new Range<>(30,30));
                            request.set(CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE,CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE_OFF);
                            if(torch) request.set(CaptureRequest.FLASH_MODE,CaptureRequest.FLASH_MODE_TORCH);
                            session.setRepeatingRequest(request.build(),captureCallback,handler);
                            handler.removeCallbacks(openTimeout);
                            handler.postDelayed(captureTimeout,CAPTURE_MS);
                        }catch(Exception e){finish("configuration_error");}
                    }
                    @Override public void onConfigureFailed(CameraCaptureSession failed){failed.close();finish("configuration_failed");}
                },handler);
            }catch(Exception e){finish("configuration_failed");}
        }
        final CameraCaptureSession.CaptureCallback captureCallback=new CameraCaptureSession.CaptureCallback(){
            @Override public void onCaptureCompleted(CameraCaptureSession s,CaptureRequest r,TotalCaptureResult result){
                if(done)return;
                resultCount++;
                Long ts=result.get(CaptureResult.SENSOR_TIMESTAMP);
                Integer ae=result.get(CaptureResult.CONTROL_AE_STATE), awb=result.get(CaptureResult.CONTROL_AWB_STATE);
                if (Boolean.TRUE.equals(result.get(CaptureResult.CONTROL_AE_LOCK)) &&
                    Boolean.TRUE.equals(result.get(CaptureResult.CONTROL_AWB_LOCK)) &&
                    ae != null && ae == CaptureResult.CONTROL_AE_STATE_LOCKED &&
                    awb != null && awb == CaptureResult.CONTROL_AWB_STATE_LOCKED) confirmedLocks++;
                if(ts!=null && metadata.size()<MAX_FRAMES*2){
                    JSObject m=new JSObject().put("exposureNs",result.get(CaptureResult.SENSOR_EXPOSURE_TIME))
                        .put("iso",result.get(CaptureResult.SENSOR_SENSITIVITY))
                        .put("frameDurationNs",result.get(CaptureResult.SENSOR_FRAME_DURATION))
                        .put("focus",result.get(CaptureResult.LENS_FOCUS_DISTANCE))
                        .put("aeState",ae).put("awbState",awb)
                        .put("aeLocked",result.get(CaptureResult.CONTROL_AE_LOCK))
                        .put("awbLocked",result.get(CaptureResult.CONTROL_AWB_LOCK));
                    metadata.put(ts,m);
                }
                // This short qualification tests locks only after observed automatic convergence.
                if(!requestedLock && ae!=null && ae==CaptureResult.CONTROL_AE_STATE_CONVERGED &&
                    awb!=null && awb==CaptureResult.CONTROL_AWB_STATE_CONVERGED &&
                    Boolean.TRUE.equals(characteristics.get(CameraCharacteristics.CONTROL_AE_LOCK_AVAILABLE)) &&
                    Boolean.TRUE.equals(characteristics.get(CameraCharacteristics.CONTROL_AWB_LOCK_AVAILABLE))){
                    requestedLock=true;
                    try{
                        request.set(CaptureRequest.CONTROL_AE_LOCK,true);
                        request.set(CaptureRequest.CONTROL_AWB_LOCK,true);
                        s.setRepeatingRequest(request.build(),this,handler);
                    }catch(Exception ignored){ /* no lock confirmation will be invented */ }
                }
            }
        };
        void onImage(ImageReader source){
            try(Image image=source.acquireLatestImage()){
                if(done || image==null)return;
                long ts=image.getTimestamp();
                if(ts<=0 || (count>0 && ts<=lastTimestamp))return;
                Image.Plane[] p=image.getPlanes();
                if(p.length!=3)return;
                double[] y=planeStats(p[0],image.getWidth(),image.getHeight(),4);
                double[] u=planeStats(p[1],(image.getWidth()+1)/2,(image.getHeight()+1)/2,2);
                double[] v=planeStats(p[2],(image.getWidth()+1)/2,(image.getHeight()+1)/2,2);
                if(y==null||u==null||v==null)return;
                if(count==0)firstTimestamp=ts; else if(ts-lastTimestamp>100_000_000L)gaps++;
                lastTimestamp=ts;
                count++;
                if(frames.length()<MAX_FRAMES)frames.put(new JSObject().put("timestampNs",Long.toString(ts))
                    .put("y",y[0]).put("u",u[0]).put("v",v[0]).put("yNearBlackFraction",y[1]).put("yNearWhiteFraction",y[2]));
            }catch(Exception e){finish("image_error");}
        }
        double[] planeStats(Image.Plane plane,int width,int height,int stride){
            ByteBuffer buf=plane.getBuffer(); int base=buf.position(), n=0, low=0, high=0; long sum=0;
            for(int y=0;y<height;y+=stride)for(int x=0;x<width;x+=stride){
                int index=base+y*plane.getRowStride()+x*plane.getPixelStride();
                if(index<base||index>=buf.limit())continue;
                int value=buf.get(index)&255;sum+=value;n++;if(value<=16)low++;if(value>=235)high++;
            }
            return n>0?new double[]{(double)sum/n,(double)low/n,(double)high/n}:null;
        }
        @Override public void onSensorChanged(SensorEvent event){
            if(done)return;
            JSObject stat=sensorStats.get(event.sensor.getType());
            if(stat==null)return;
            int n=stat.optInt("count",0);
            if(n==0)stat.put("firstTimestampNs",Long.toString(event.timestamp));
            stat.put("lastTimestampNs",Long.toString(event.timestamp)).put("count",n+1);
            JSArray values=new JSArray();
            for(float value:event.values)if(Float.isFinite(value))values.put((Object) Float.valueOf(value));
            stat.put("latest",values);
        }
        @Override public void onAccuracyChanged(Sensor sensor,int accuracy){}
        void finish(String reason){
            if(done)return;done=true;
            handler.removeCallbacks(openTimeout);
            handler.removeCallbacks(captureTimeout);
            handler.removeCallbacks(thermalCheck);
            try{sm.unregisterListener(this);}catch(Exception ignored){}
            try{if(session!=null)session.close();}catch(Exception ignored){}
            try{if(device!=null)device.close();}catch(Exception ignored){}
            try{if(reader!=null)reader.close();}catch(Exception ignored){}
            JSArray sensors=new JSArray();
            for(JSObject stat:sensorStats.values())sensors.put(stat);
            for(int i=0;i<frames.length();i++){
                try{
                    JSObject frame=(JSObject)frames.getJSONObject(i);
                    JSObject match=metadata.get(Long.parseLong(frame.getString("timestampNs")));
                    if(match!=null)frame.put("metadata",match);
                }catch(Exception ignored){}
            }
            double fps=count>1&&lastTimestamp>firstTimestamp?(count-1)*1e9/(lastTimestamp-firstTimestamp):0;
            if(!opening)release();
            JSObject out=new JSObject().put("cameraId",id).put("reason",reason)
                .put("width",size.getWidth()).put("height",size.getHeight()).put("torchRequested",torch)
                .put("fixed30Requested",fixed30(characteristics)).put("frames",frames).put("frameCount",count)
                .put("fpsMeasured",fps).put("gapsOver100Ms",gaps).put("captureResults",resultCount)
                .put("lockRequested",requestedLock).put("confirmedLockFrames",confirmedLocks)
                .put("cameraTimestampSource",characteristics.get(CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE))
                .put("sensorClock","elapsedRealtimeNanos").put("sensors",sensors)
                .put("elapsedMs",(SystemClock.elapsedRealtimeNanos()-started)/1e6);
            call.resolve(out);
            // A delayed open must close its camera in the callback. Until then
            // retain ownership; never issue a second open on an unresolved probe.
            if(!opening)thread.quitSafely();
        }
        void release(){ synchronized(guard){if(active==this)active=null;} }
    }
}
