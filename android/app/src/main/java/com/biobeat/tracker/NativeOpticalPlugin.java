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
import android.hardware.camera2.params.OutputConfiguration;
import android.hardware.camera2.params.SessionConfiguration;
import android.media.Image;
import android.media.ImageReader;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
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
import java.util.ArrayDeque;
import java.util.HashSet;
import java.util.Set;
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
    private MotionStream motion;
    private static final int[] AUX_TYPES = {Sensor.TYPE_ACCELEROMETER, Sensor.TYPE_GYROSCOPE, Sensor.TYPE_LIGHT, Sensor.TYPE_PROXIMITY};
    private volatile boolean paused = false;

    private CameraManager cameras() {
        return (CameraManager) getContext().getSystemService(Context.CAMERA_SERVICE);
    }

    // Shared sensor registration policy for qualification and live DSP input.
    // IMU: 50 Hz requested, environmental sensors: on-change / at most 5 Hz requested.
    private Set<Integer> registerAuxiliarySensors(SensorManager sm, SensorEventListener listener, Handler handler) {
        Set<Integer> enabled = new HashSet<>();
        if (sm == null) return enabled;
        for (int type : AUX_TYPES) {
            Sensor sensor = sm.getDefaultSensor(type);
            int periodUs = type == Sensor.TYPE_ACCELEROMETER || type == Sensor.TYPE_GYROSCOPE ? 20000 : 200000;
            if (sensor != null && sm.registerListener(listener, sensor, periodUs, 0, handler)) enabled.add(type);
        }
        return enabled;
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
                JSObject entry = cameraEntry(id,c);
                if (Build.VERSION.SDK_INT >= 28) {
                    JSArray ids = new JSArray(), physicalEntries = new JSArray();
                    for (String physical : c.getPhysicalCameraIds()) {
                        ids.put(physical);
                        try {
                            JSObject info = cameraEntry(physical,manager.getCameraCharacteristics(physical));
                            physicalEntries.put(info);
                        } catch (Exception ignored) {
                            // HAL may advertise a member that has no public characteristics.
                            // Preserve its identity without claiming support.
                            physicalEntries.put(new JSObject().put("id",physical).put("unavailable",true));
                        }
                    }
                    entry.put("physicalIds", ids).put("physicalCameras",physicalEntries)
                        .put("syncType",c.get(CameraCharacteristics.LOGICAL_MULTI_CAMERA_SENSOR_SYNC_TYPE));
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
            for (int type : AUX_TYPES) {
                Sensor s = sm.getDefaultSensor(type);
                if (s != null) sensors.put(new JSObject().put("type", type).put("name", s.getName()).put("minDelayUs", s.getMinDelay()));
            }
            call.resolve(new JSObject().put("model", Build.MODEL).put("cameras", entries)
                .put("concurrentCameraSets", concurrent).put("sensors", sensors)
                .put("cameraPermission", permission())
                .put("fingerprintPresent", getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_FINGERPRINT)));
        } catch (Exception e) { call.reject("No se pudo consultar Camera2: " + e.getMessage()); }
    }

    private static JSObject cameraEntry(String id, CameraCharacteristics c) {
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
        JSArray focalLengths = new JSArray();
        float[] focal = c.get(CameraCharacteristics.LENS_INFO_AVAILABLE_FOCAL_LENGTHS);
        if (focal != null) for (float value : focal) if (Float.isFinite(value)) focalLengths.put((Object)Float.valueOf(value));
        entry.put("focalLengths",focalLengths).put("orientation",c.get(CameraCharacteristics.SENSOR_ORIENTATION));
        return entry;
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
        Size best = null, fast = null;
        if (sizes != null) for (Size s : sizes) {
            if (s.getWidth() > 640 || s.getHeight() > 480) continue;
            if (best == null || s.getWidth() * s.getHeight() > best.getWidth() * best.getHeight()) best = s;
            long duration = map.getOutputMinFrameDuration(ImageFormat.YUV_420_888, s);
            if (duration > 0 && duration <= 34_000_000L &&
                (fast == null || s.getWidth() * s.getHeight() > fast.getWidth() * fast.getHeight())) fast = s;
        }
        return fast != null ? fast : best;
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
        String physicalId = call.getString("physicalId");
        boolean torch = Boolean.TRUE.equals(call.getBoolean("torch", false));
        try {
            CameraManager cm = cameras();
            boolean publicId = false;
            for (String candidate : cm.getCameraIdList()) if (candidate.equals(id)) publicId = true;
            if (!publicId) { call.reject("La cámara no es accesible por la API pública."); return; }
            CameraCharacteristics c = cm.getCameraCharacteristics(id);
            CameraCharacteristics selected = c;
            if (physicalId != null) {
                if (Build.VERSION.SDK_INT < 28 || !c.getPhysicalCameraIds().contains(physicalId)) {
                    call.reject("La lente física no pertenece a la cámara lógica seleccionada."); return;
                }
                selected = cm.getCameraCharacteristics(physicalId);
            }
            Size size = chooseSize(selected);
            if (size == null) { call.reject("No hay salida YUV compatible con el presupuesto de prueba."); return; }
            if (torch && !Boolean.TRUE.equals(c.get(CameraCharacteristics.FLASH_INFO_AVAILABLE))) {
                call.reject("La cámara seleccionada no dispone de flash."); return;
            }
            synchronized (guard) {
                if (paused || active != null || motion != null) { call.reject("Ya existe una adquisición activa o la aplicación está en pausa."); return; }
                active = new Probe(call, cm, id, physicalId, c, selected, size, torch);
                active.begin();
            }
        } catch (Exception e) { call.reject("No se pudo iniciar Camera2: " + e.getMessage()); }
    }

    @PluginMethod public void cancel(PluginCall call) {
        cancelActive("cancelled");
        // A close request is not proof of release. Never open the WebView camera
        // while a delayed Camera2 open still owns the native qualification.
        Handler main = new Handler(Looper.getMainLooper());
        long deadline = SystemClock.elapsedRealtime() + OPEN_TIMEOUT_MS + 1000;
        main.post(new Runnable() {
            @Override public void run() {
                synchronized (guard) { if (active == null) { call.resolve(); return; } }
                if (SystemClock.elapsedRealtime() >= deadline) { call.reject("Camera2 todavía no liberó la sesión."); return; }
                main.postDelayed(this, 40);
            }
        });
    }
    @Override protected void handleOnPause() { paused = true; cancelActive("paused"); stopMotionInternal(null); super.handleOnPause(); }
    @Override protected void handleOnResume() { paused = false; super.handleOnResume(); }
    @Override protected void handleOnDestroy() { paused = true; cancelActive("destroyed"); stopMotionInternal(null); super.handleOnDestroy(); }

    @PluginMethod public void startMotion(PluginCall call) {
        String token = call.getString("sessionId");
        if (token == null || token.isEmpty()) { call.reject("Sesión IMU inválida."); return; }
        synchronized (guard) {
            if (paused || active != null || motion != null) { call.reject("Sensores ocupados o aplicación en pausa."); return; }
            MotionStream stream = new MotionStream(token);
            try {
                Set<Integer> enabled = registerAuxiliarySensors(stream.sm, stream, stream.handler);
                if (!enabled.contains(Sensor.TYPE_ACCELEROMETER)) {
                    stream.close(); call.reject("Acelerómetro nativo no disponible."); return;
                }
                motion = stream;
                JSArray types = new JSArray();
                for (int type : enabled) types.put(type);
                call.resolve(new JSObject().put("sessionId", token).put("sensorTypes", types));
            } catch (Exception e) { stream.close(); call.reject("No se pudo iniciar IMU nativa."); }
        }
    }
    @PluginMethod public void readMotion(PluginCall call) {
        synchronized (guard) {
            String token = call.getString("sessionId");
            if (motion == null || !motion.token.equals(token)) { call.reject("Sesión IMU no vigente."); return; }
            call.resolve(motion.drain());
        }
    }
    @PluginMethod public void stopMotion(PluginCall call) {
        String token = call.getString("sessionId");
        if (token != null) stopMotionInternal(token);
        call.resolve();
    }
    private void stopMotionInternal(String token) {
        synchronized (guard) {
            if (motion != null && (token == null || motion.token.equals(token))) {
                MotionStream previous = motion;
                motion = null;
                previous.close();
            }
        }
    }

    // Only one producer of motion samples; no camera, no physiological estimates,
    // no storage. Bounded FIFO and sensor hardware timestamps.
    private final class MotionStream implements SensorEventListener {
        final String token;
        final SensorManager sm = (SensorManager) getContext().getSystemService(Context.SENSOR_SERVICE);
        final HandlerThread thread = new HandlerThread("BioBeat-IMU");
        final Handler handler;
        final ArrayDeque<JSObject> samples = new ArrayDeque<>();
        final Map<Integer, JSObject> environment = new HashMap<>();
        float gx, gy, gz;
        long gyroTime, lastAccelerationTime;
        boolean closed;
        int dropped;
        MotionStream(String token) {
            this.token = token;
            thread.start();
            handler = new Handler(thread.getLooper());
        }
        @Override public synchronized void onSensorChanged(SensorEvent event) {
            if (closed || event.timestamp <= 0 || event.values.length == 0) return;
            int type = event.sensor.getType();
            for (float v : event.values) if (!Float.isFinite(v)) return;
            if (type == Sensor.TYPE_GYROSCOPE && event.values.length >= 3) {
                gx = event.values[0]; gy = event.values[1]; gz = event.values[2]; gyroTime = event.timestamp;
            } else if (type == Sensor.TYPE_ACCELEROMETER && event.values.length >= 3 && event.timestamp > lastAccelerationTime) {
                lastAccelerationTime = event.timestamp;
                JSObject sample = new JSObject().put("elapsedMs", event.timestamp / 1e6)
                    .put("x", (double)event.values[0]).put("y", (double)event.values[1]).put("z", (double)event.values[2]);
                // Angular rates are optional, and cannot be paired with a stale or future gyro sample.
                if (gyroTime > 0 && event.timestamp >= gyroTime && event.timestamp - gyroTime <= 60_000_000L) {
                    sample.put("alpha", Math.toDegrees(gz)).put("beta", Math.toDegrees(gx)).put("gamma", Math.toDegrees(gy));
                }
                if (samples.size() >= 64) { samples.removeFirst(); dropped++; }
                samples.addLast(sample);
            } else if (type == Sensor.TYPE_LIGHT || type == Sensor.TYPE_PROXIMITY) {
                // Keep context only: not a pulse, not contact on the rear lens, not blood pressure.
                environment.put(type, new JSObject().put("type",type).put("elapsedMs",event.timestamp / 1e6).put("value",(double)event.values[0]));
            }
        }
        @Override public void onAccuracyChanged(Sensor sensor, int accuracy) {}
        synchronized JSObject drain() {
            JSArray batch = new JSArray();
            while (!samples.isEmpty()) batch.put(samples.removeFirst());
            JSArray context = new JSArray();
            for (JSObject e : environment.values()) context.put(e);
            int lost = dropped; dropped = 0;
            return new JSObject().put("sessionId",token).put("samples",batch).put("dropped",lost)
                .put("environment",context).put("elapsedMs",SystemClock.elapsedRealtimeNanos() / 1e6);
        }
        synchronized void close() {
            closed = true;
            if (sm != null) sm.unregisterListener(this);
            samples.clear(); environment.clear();
            thread.quitSafely();
        }
    }
    private void cancelActive(String reason) {
        synchronized (guard) { if (active != null) { Probe p = active; p.handler.post(() -> p.finish(reason)); } }
    }

    private final class Probe implements SensorEventListener {
        final PluginCall call;
        final CameraManager cm;
        final String id, physicalId;
        final CameraCharacteristics characteristics, selectedCharacteristics;
        final Set<String> observedPhysicalIds = new HashSet<>();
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
        Probe(PluginCall call, CameraManager cm, String id, String physicalId, CameraCharacteristics c, CameraCharacteristics selected, Size size, boolean torch) {
            this.call=call; this.cm=cm; this.id=id; this.physicalId=physicalId; this.characteristics=c; this.selectedCharacteristics=selected; this.size=size; this.torch=torch;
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
                    for (int type : registerAuxiliarySensors(sm,this,handler)) {
                        Sensor s=sm.getDefaultSensor(type);
                        sensorStats.put(type,new JSObject().put("type",type).put("name",s.getName()).put("count",0));
                    }
                    opening=true;
                    cm.openCamera(id,new CameraDevice.StateCallback(){
                        @Override public void onOpened(CameraDevice camera){
                            opening=false;
                            if(done){device=camera;camera.close();return;}
                            device=camera;
                            configure();
                        }
                        @Override public void onDisconnected(CameraDevice camera){opening=false;device=camera;if(done)camera.close();else finish("disconnected");}
                        @Override public void onError(CameraDevice camera,int error){opening=false;device=camera;if(done)camera.close();else finish("camera_error_"+error);}
                        @Override public void onClosed(CameraDevice camera){if(done){release();thread.quitSafely();}}
                    },handler);
                    handler.postDelayed(openTimeout,OPEN_TIMEOUT_MS);
                    handler.postDelayed(thermalCheck,500);
                } catch (Exception e){ opening=false;finish("open_failed"); }
            });
        }
        void configure(){
            try {
                CameraCaptureSession.StateCallback callback = new CameraCaptureSession.StateCallback(){
                    @Override public void onConfigured(CameraCaptureSession configured){
                        if(done){configured.close();return;}
                        session=configured;
                        try{
                            request=device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
                            request.addTarget(reader.getSurface());
                            request.set(CaptureRequest.CONTROL_AE_MODE,CaptureRequest.CONTROL_AE_MODE_ON);
                            request.set(CaptureRequest.CONTROL_AWB_MODE,CaptureRequest.CONTROL_AWB_MODE_AUTO);
                            if(fixed30(characteristics) && fixed30(selectedCharacteristics)) request.set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE,new Range<>(30,30));
                            request.set(CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE,CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE_OFF);
                            if(torch) request.set(CaptureRequest.FLASH_MODE,CaptureRequest.FLASH_MODE_TORCH);
                            session.setRepeatingRequest(request.build(),captureCallback,handler);
                            handler.removeCallbacks(openTimeout);
                            handler.postDelayed(captureTimeout,CAPTURE_MS);
                        }catch(Exception e){finish("configuration_error");}
                    }
                    @Override public void onConfigureFailed(CameraCaptureSession failed){failed.close();finish("configuration_failed");}
                };
                if (physicalId != null && Build.VERSION.SDK_INT >= 28) {
                    OutputConfiguration output = new OutputConfiguration(reader.getSurface());
                    output.setPhysicalCameraId(physicalId);
                    device.createCaptureSession(new SessionConfiguration(SessionConfiguration.SESSION_REGULAR,
                        Collections.singletonList(output), command -> handler.post(command), callback));
                } else {
                    device.createCaptureSession(Collections.singletonList(reader.getSurface()),callback,handler);
                }
            }catch(Exception e){finish("configuration_failed");}
        }
        final CameraCaptureSession.CaptureCallback captureCallback=new CameraCaptureSession.CaptureCallback(){
            @Override public void onCaptureCompleted(CameraCaptureSession s,CaptureRequest r,TotalCaptureResult result){
                if(done)return;
                resultCount++;
                CaptureResult observed = result;
                if (Build.VERSION.SDK_INT >= 28) {
                    if (physicalId != null) {
                        observed = result.getPhysicalCameraTotalResults().get(physicalId);
                        if (observed == null) return; // no metadata from another lens substituted
                        observedPhysicalIds.add(physicalId);
                    } else if (Build.VERSION.SDK_INT >= 29) {
                        String activeId = result.get(CaptureResult.LOGICAL_MULTI_CAMERA_ACTIVE_PHYSICAL_ID);
                        if (activeId != null) observedPhysicalIds.add(activeId);
                    }
                }
                Long ts=observed.get(CaptureResult.SENSOR_TIMESTAMP);
                Integer ae=observed.get(CaptureResult.CONTROL_AE_STATE), awb=observed.get(CaptureResult.CONTROL_AWB_STATE);
                if (Boolean.TRUE.equals(observed.get(CaptureResult.CONTROL_AE_LOCK)) &&
                    Boolean.TRUE.equals(observed.get(CaptureResult.CONTROL_AWB_LOCK)) &&
                    ae != null && ae == CaptureResult.CONTROL_AE_STATE_LOCKED &&
                    awb != null && awb == CaptureResult.CONTROL_AWB_STATE_LOCKED) confirmedLocks++;
                if(ts!=null && metadata.size()<MAX_FRAMES*2){
                    JSObject m=new JSObject().put("exposureNs",observed.get(CaptureResult.SENSOR_EXPOSURE_TIME))
                        .put("iso",observed.get(CaptureResult.SENSOR_SENSITIVITY))
                        .put("frameDurationNs",observed.get(CaptureResult.SENSOR_FRAME_DURATION))
                        .put("focus",observed.get(CaptureResult.LENS_FOCUS_DISTANCE))
                        .put("aeState",ae).put("awbState",awb)
                        .put("aeLocked",observed.get(CaptureResult.CONTROL_AE_LOCK))
                        .put("awbLocked",observed.get(CaptureResult.CONTROL_AWB_LOCK));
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
                    .put("receivedElapsedNs",Long.toString(SystemClock.elapsedRealtimeNanos()))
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
            int matchedFrames=0, matchedLocks=0;
            for(int i=0;i<frames.length();i++){
                try{
                    JSObject frame=(JSObject)frames.getJSONObject(i);
                    JSObject match=metadata.get(Long.parseLong(frame.getString("timestampNs")));
                    if(match!=null){
                        frame.put("metadata",match); matchedFrames++;
                        if(match.optBoolean("aeLocked") && match.optBoolean("awbLocked") &&
                            match.optInt("aeState",-1)==CaptureResult.CONTROL_AE_STATE_LOCKED &&
                            match.optInt("awbState",-1)==CaptureResult.CONTROL_AWB_STATE_LOCKED) matchedLocks++;
                    }
                }catch(Exception ignored){}
            }
            double fps=count>1&&lastTimestamp>firstTimestamp?(count-1)*1e9/(lastTimestamp-firstTimestamp):0;
            if(!opening && device==null)release();
            JSArray observedIds=new JSArray();
            for(String observedId:observedPhysicalIds) observedIds.put(observedId);
            JSObject out=new JSObject().put("cameraId",id).put("physicalId",physicalId).put("observedPhysicalIds",observedIds)
                .put("matchedMetadataFrames",matchedFrames).put("reason",reason)
                .put("width",size.getWidth()).put("height",size.getHeight()).put("torchRequested",torch)
                .put("fixed30Requested",fixed30(characteristics) && fixed30(selectedCharacteristics)).put("frames",frames).put("frameCount",count)
                .put("fpsMeasured",fps).put("gapsOver100Ms",gaps).put("captureResults",resultCount)
                .put("lockRequested",requestedLock).put("confirmedLockFrames",matchedLocks).put("confirmedLockResults",confirmedLocks)
                .put("cameraTimestampSource",selectedCharacteristics.get(CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE))
                .put("sensorClock","elapsedRealtimeNanos").put("sensors",sensors)
                .put("elapsedMs",(SystemClock.elapsedRealtimeNanos()-started)/1e6);
            call.resolve(out);
            // A delayed open must close its camera in the callback. Until then
            // retain ownership; never issue a second open on an unresolved probe.
            if(!opening && device==null)thread.quitSafely();
        }
        void release(){ synchronized(guard){if(active==this)active=null;} }
    }
}
