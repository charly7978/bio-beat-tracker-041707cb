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
import android.util.Base64;
import android.util.Size;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.nio.ByteBuffer;
import java.util.Collections;
import java.util.ArrayList;
import java.util.List;
import java.util.LinkedHashMap;
import java.util.ArrayDeque;
import java.util.HashSet;
import java.util.Set;
import java.util.HashMap;
import java.util.Map;
import org.json.JSONObject;

/** Foreground, bounded acquisition qualification. No vital estimates or biometric templates. */
@CapacitorPlugin(name = "NativeOptical", permissions={@Permission(alias="acoustic", strings={Manifest.permission.RECORD_AUDIO})})
public class NativeOpticalPlugin extends Plugin {
    private static final int MAX_FRAMES = 100;
    private static final long CAPTURE_MS = 3000;
    private static final long OPEN_TIMEOUT_MS = 5000;
    private final Object guard = new Object();
    private Probe active;
    private MotionStream motion;
    private static final int[] AUX_TYPES = {Sensor.TYPE_ACCELEROMETER, Sensor.TYPE_GYROSCOPE, Sensor.TYPE_LINEAR_ACCELERATION, Sensor.TYPE_GRAVITY, Sensor.TYPE_LIGHT, Sensor.TYPE_PROXIMITY};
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
            int periodUs = type == Sensor.TYPE_ACCELEROMETER || type == Sensor.TYPE_GYROSCOPE || type == Sensor.TYPE_LINEAR_ACCELERATION || type == Sensor.TYPE_GRAVITY ? 20000 : 200000;
            if (sensor != null && sm.registerListener(listener, sensor, periodUs, 0, handler)) enabled.add(type);
        }
        return enabled;
    }

    private boolean permission() {
        return getContext().checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
    }

    // T803E reports only 0/1 in getCameraIdList, yet actual Camera2 qualification
    // delivered YUV from 2, 3 and 4 with ordinary CAMERA permission.
    // Query each discovered ID; no system identity, private HAL or root is used.
    private Set<String> candidateIds(CameraManager manager) throws android.hardware.camera2.CameraAccessException {
        Set<String> ids = new java.util.LinkedHashSet<>();
        Collections.addAll(ids,manager.getCameraIdList());
        if ("T803E".equals(Build.MODEL)) for(String id:new String[]{"2","3","4"}) {
            try {manager.getCameraCharacteristics(id);ids.add(id);} catch(Exception ignored){}
        }
        return ids;
    }

    @PluginMethod
    public void inventory(PluginCall call) {
        try {
            CameraManager manager = cameras();
            JSArray entries = new JSArray();
            Set<String> listed=new HashSet<>(java.util.Arrays.asList(manager.getCameraIdList()));
            for (String id : candidateIds(manager)) {
                CameraCharacteristics c = manager.getCameraCharacteristics(id);
                JSObject entry = cameraEntry(id,c).put("listed",listed.contains(id));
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
                Sensor s = sm == null ? null : sm.getDefaultSensor(type);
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
            if (s.getWidth() == 320 && s.getHeight() == 240) return s;
            if (s.getWidth() > 640 || s.getHeight() > 480) continue;
            if (best == null || s.getWidth() * s.getHeight() > best.getWidth() * best.getHeight()) best = s;
            long duration = map.getOutputMinFrameDuration(ImageFormat.YUV_420_888, s);
            if (duration > 0 && duration <= 34_000_000L &&
                (fast == null || s.getWidth() * s.getHeight() > fast.getWidth() * fast.getHeight())) fast = s;
        }
        return fast != null ? fast : best;
    }
    /** Measured on TCL T803E: 160x96 dual YUV sustained 24.7 FPS per lens
     * rather than about 12.5 FPS at the previous size. Single lens unchanged. */
    private static Size chooseLiveSize(CameraCharacteristics c, boolean qualifiedPair) {
        if (qualifiedPair && "T803E".equals(Build.MODEL)) {
            StreamConfigurationMap map=c.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
            Size[] sizes=map==null?null:map.getOutputSizes(ImageFormat.YUV_420_888);
            if(sizes!=null) for(Size size:sizes) if(size.getWidth()==160 && size.getHeight()==96) return size;
        }
        return chooseSize(c);
    }
    private boolean tooHot() {
        Intent battery = getContext().registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        if (battery != null && battery.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0) >= 450) return true;
        PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        return Build.VERSION.SDK_INT >= 29 && pm != null &&
            pm.getCurrentThermalStatus() >= PowerManager.THERMAL_STATUS_SEVERE;
    }

    @PluginMethod
    public void probe(PluginCall call) { openOptical(call, null); }

    @PluginMethod public void startLive(PluginCall call) {
        String token = call.getString("sessionId");
        if (token == null || token.isEmpty()) { call.reject("Sesión inválida."); return; }
        openOptical(call, token);
    }

    @PluginMethod public void liveClock(PluginCall call) {
        call.resolve(new JSObject().put("elapsedMs",SystemClock.elapsedRealtimeNanos()/1e6));
    }

    @PluginMethod public void liveStatus(PluginCall call) {
        synchronized (guard) {
            if (active == null || !active.matchesLive(call.getString("sessionId")) || active.done) {
                call.reject("Captura Camera2 no vigente."); return;
            }
            Probe p = active;
            boolean enqueued = p.handler.post(() -> {
                if (p.done) { call.reject("Captura Camera2 finalizada."); return; }
                long now = SystemClock.elapsedRealtimeNanos();
                JSArray streams = new JSArray();
                for (LensCapture lens : p.lenses) {
                    if (lens.disabled) continue;
                    double fps = lens.count > 1 && lens.lastTimestamp > lens.firstTimestamp
                        ? (lens.count - 1) * 1e9 / (lens.lastTimestamp - lens.firstTimestamp) : 0;
                    streams.put(new JSObject().put("physicalId", lens.physicalId == null ? lens.ownerId : lens.physicalId)
                        .put("frames", lens.count).put("fps", fps).put("gaps", lens.gaps)
                        .put("ageMs",lens.lastReceivedNs>0?(now-lens.lastReceivedNs)/1e6:null)
                        .put("physicalEvidence",lens.physicalId!=null && lens.hasCurrentIdentity(now)));
                }
                call.resolve(new JSObject().put("lenses", streams).put("elapsedMs",now/1e6)
                    .put("torchEvidence",p.torchEvidence(now)));
            });
            if (!enqueued) call.reject("Captura Camera2 finalizada.");
        }
    }

    @PluginMethod public void readLive(PluginCall call) {
        synchronized (guard) {
            if (active == null || !active.matchesLive(call.getString("sessionId")) || active.done) {
                call.reject("Captura Camera2 no vigente."); return;
            }
            JSObject frame = active.latestLiveFrame;
            active.lastReadNs=SystemClock.elapsedRealtimeNanos();
            if (frame != null && frame.optInt("sequence",0) <= call.getInt("afterSequence",0)) frame = null;
            call.resolve(new JSObject().put("frame", frame).put("elapsedMs", SystemClock.elapsedRealtimeNanos()/1e6));
        }
    }

    @PluginMethod public void stopLive(PluginCall call) {
        final Probe target;
        synchronized (guard) {
            if (active == null || !active.matchesLive(call.getString("sessionId"))) { call.resolve(); return; }
            target = active;
            target.handler.post(() -> target.finish("cancelled"));
        }
        awaitRelease(call, target);
    }

    @PluginMethod public void setLiveLock(PluginCall call) {
        synchronized (guard) {
            if (active == null || !active.matchesLive(call.getString("sessionId"))) { call.reject("Sesión no vigente."); return; }
            Probe p = active;
            boolean lock = Boolean.TRUE.equals(call.getBoolean("lock", false));
            p.handler.post(() -> p.setContactLock(lock));
        }
        call.resolve();
    }

    private void openOptical(PluginCall call, String liveToken) {
        if (!permission()) { call.reject("Falta permiso de cámara."); return; }
        if (paused || tooHot()) { call.reject("Prueba no iniciada: aplicación en pausa o temperatura elevada."); return; }
        String id = call.getString("cameraId");
        String physicalId = call.getString("physicalId");
        JSArray requestedIds = call.getArray("physicalIds");
        JSArray additionalIds = liveToken == null ? null : call.getArray("additionalCameraIds");
        boolean torch = Boolean.TRUE.equals(call.getBoolean("torch", false));
        try {
            CameraManager cm = cameras();
            Set<String> available = candidateIds(cm);
            if (!available.contains(id)) { call.reject("ID no cualificado para esta familia de dispositivos."); return; }
            CameraCharacteristics c = cm.getCameraCharacteristics(id);
            List<String> ids = new ArrayList<>();
            if (requestedIds != null) {
                if (physicalId != null || requestedIds.length() < 1 || Build.VERSION.SDK_INT < 28 || requestedIds.length() > c.getPhysicalCameraIds().size()) {
                    call.reject("Seleccioná lentes físicas distintas de la cámara lógica."); return;
                }
                for (int i=0;i<requestedIds.length();i++) ids.add(requestedIds.getString(i));
                if (new HashSet<>(ids).size()!=ids.size()) { call.reject("Lentes duplicadas."); return; }
            } else ids.add(physicalId);
            List<LensCapture> lenses = new ArrayList<>();
            for (String lensId : ids) {
                CameraCharacteristics selected = c;
                if (lensId != null) {
                    if (Build.VERSION.SDK_INT < 28 || !c.getPhysicalCameraIds().contains(lensId)) {
                        call.reject("La lente física no pertenece a la cámara lógica seleccionada."); return;
                    }
                    selected = cm.getCameraCharacteristics(lensId);
                } else if (requestedIds != null) { call.reject("ID de lente inválido."); return; }
                Size size = chooseLiveSize(selected, liveToken != null && "4".equals(id) && ids.size()==2 && ids.contains("0") && ids.contains("2"));
                if (size == null) { call.reject("No hay salida YUV compatible para la lente "+lensId); return; }
                lenses.add(new LensCapture(lensId, selected, size, id));
            }
            if (additionalIds != null && additionalIds.length() > 0) {
                if (Build.VERSION.SDK_INT < 30) { call.reject("Camera2 no declara grupos concurrentes."); return; }
                Set<String> devices = new HashSet<>();
                devices.add(id);
                Set<String> used = new HashSet<>();
                used.add(id);
                used.addAll(c.getPhysicalCameraIds());
                for (int i=0;i<additionalIds.length();i++) {
                    String extra=additionalIds.getString(i);
                    if(!available.contains(extra)||!used.add(extra))throw new IllegalArgumentException("Cámara adicional inválida o duplicada");
                    CameraCharacteristics ec=cm.getCameraCharacteristics(extra);
                    // A second logical device can be independent, e.g. a front camera.
                    // Never request a member of another device a second time.
                    if(!Collections.disjoint(used,ec.getPhysicalCameraIds()))throw new IllegalArgumentException("Las cámaras comparten una lente física");
                    used.addAll(ec.getPhysicalCameraIds());
                    devices.add(extra);
                    Size es=chooseSize(ec);
                    if(es==null)throw new IllegalArgumentException("Sin YUV en "+extra);
                    lenses.add(new LensCapture(null,ec,es,extra));
                }
                boolean declared=false;
                for (Set<String> set:cm.getConcurrentCameraIds()) if(set.containsAll(devices)){declared=true;break;}
                if (!declared) { call.reject("Combinación no declarada por Camera2."); return; }
            }
            if (torch && !Boolean.TRUE.equals(c.get(CameraCharacteristics.FLASH_INFO_AVAILABLE))) {
                call.reject("La cámara seleccionada no dispone de flash."); return;
            }
            synchronized (guard) {
                if (paused || active != null || (liveToken == null && motion != null)) { call.reject("Ya existe una adquisición activa o la aplicación está en pausa."); return; }
                active = new Probe(call, cm, id, c, lenses, torch, liveToken);
                active.begin();
            }
        } catch (Exception e) { call.reject("No se pudo iniciar Camera2: " + e.getMessage()); }
    }

    @PluginMethod public void cancel(PluginCall call) {
        final Probe target;
        synchronized (guard) {
            if (active == null) { call.resolve(); return; }
            target = active;
            target.handler.post(() -> target.finish("cancelled"));
        }
        awaitRelease(call, target);
    }
    private void awaitRelease(PluginCall call, Probe target) {
        // A close request is not proof of release. Never open the WebView camera
        // while a delayed Camera2 open still owns the native qualification.
        Handler main = new Handler(Looper.getMainLooper());
        long deadline = SystemClock.elapsedRealtime() + OPEN_TIMEOUT_MS + 1000;
        main.post(new Runnable() {
            @Override public void run() {
                synchronized (guard) { if (active != target) { call.resolve(); return; } }
                if (SystemClock.elapsedRealtime() >= deadline) { call.reject("Camera2 todavía no liberó la sesión."); return; }
                main.postDelayed(this, 40);
            }
        });
    }
    @Override protected void handleOnPause() { paused = true; cancelActive("paused"); stopMotionInternal(null); super.handleOnPause(); }
    @Override protected void handleOnResume() { paused = false; super.handleOnResume(); }
    @Override protected void handleOnDestroy() { paused = true; cancelActive("destroyed"); stopMotionInternal(null); super.handleOnDestroy(); }

    @PluginMethod public void requestAcousticPermission(PluginCall call) {
        if(getContext().checkSelfPermission(Manifest.permission.RECORD_AUDIO)==PackageManager.PERMISSION_GRANTED)acousticPermissionResult(call);
        else requestPermissionForAlias("acoustic",call,"acousticPermissionResult");
    }
    @PermissionCallback private void acousticPermissionResult(PluginCall call){
        call.resolve(new JSObject().put("granted",getContext().checkSelfPermission(Manifest.permission.RECORD_AUDIO)==PackageManager.PERMISSION_GRANTED));
    }

    @PluginMethod public void stopAcoustic(PluginCall call) {
        synchronized(guard){if(motion!=null)motion.stopAcoustic();}
        call.resolve();
    }

    @PluginMethod public void startMotion(PluginCall call) {
        String token = call.getString("sessionId");
        if (token == null || token.isEmpty()) { call.reject("Sesión IMU inválida."); return; }
        synchronized (guard) {
            if (paused || (active != null && active.liveToken == null) || motion != null) { call.reject("Sensores ocupados o aplicación en pausa."); return; }
            MotionStream stream = new MotionStream(token);
            try {
                Set<Integer> enabled = registerAuxiliarySensors(stream.sm, stream, stream.handler);
                if (!enabled.contains(Sensor.TYPE_ACCELEROMETER)) {
                    stream.close(); call.reject("Acelerómetro nativo no disponible."); return;
                }
                if(Boolean.TRUE.equals(call.getBoolean("acoustic",false)) && getContext().checkSelfPermission(Manifest.permission.RECORD_AUDIO)==PackageManager.PERMISSION_GRANTED){
                    try{AcousticContext context=new AcousticContext(getContext());context.start();stream.acoustic=context;}catch(RuntimeException ignored){}
                }
                motion = stream;
                JSArray types = new JSArray();
                for (int type : enabled) types.put(type);
                call.resolve(new JSObject().put("sessionId", token).put("sensorTypes", types).put("acousticActive",stream.acoustic!=null));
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
        long gyroTime, lastAccelerationTime, linearTime, gravityTime;
        float lx,ly,lz,gravX,gravY,gravZ;
        boolean closed;
        AcousticContext acoustic;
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
            } else if (type == Sensor.TYPE_LINEAR_ACCELERATION && event.values.length >= 3) {
                lx=event.values[0];ly=event.values[1];lz=event.values[2];linearTime=event.timestamp;
            } else if (type == Sensor.TYPE_GRAVITY && event.values.length >= 3) {
                gravX=event.values[0];gravY=event.values[1];gravZ=event.values[2];gravityTime=event.timestamp;
            } else if (type == Sensor.TYPE_ACCELEROMETER && event.values.length >= 3 && event.timestamp > lastAccelerationTime) {
                lastAccelerationTime = event.timestamp;
                JSObject sample = new JSObject().put("elapsedMs", event.timestamp / 1e6)
                    .put("x", (double)event.values[0]).put("y", (double)event.values[1]).put("z", (double)event.values[2]);
                // Angular rates are optional, and cannot be paired with a stale or future gyro sample.
                if (gyroTime > 0 && event.timestamp >= gyroTime && event.timestamp - gyroTime <= 60_000_000L) {
                    sample.put("alpha", Math.toDegrees(gz)).put("beta", Math.toDegrees(gx)).put("gamma", Math.toDegrees(gy));
                }
                if(linearTime>0 && event.timestamp>=linearTime && event.timestamp-linearTime<=60_000_000L){
                    sample.put("linear",new JSObject().put("x",(double)lx).put("y",(double)ly).put("z",(double)lz).put("ageMs",(event.timestamp-linearTime)/1e6));
                }
                if(gravityTime>0 && event.timestamp>=gravityTime && event.timestamp-gravityTime<=60_000_000L){
                    sample.put("gravity",new JSObject().put("x",(double)gravX).put("y",(double)gravY).put("z",(double)gravZ).put("ageMs",(event.timestamp-gravityTime)/1e6));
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
                .put("environment",context).put("acoustic",acoustic==null?null:acoustic.snapshot()).put("elapsedMs",SystemClock.elapsedRealtimeNanos() / 1e6);
        }
        synchronized void stopAcoustic(){if(acoustic!=null){acoustic.stop();acoustic=null;}}
        synchronized void close() {
            closed = true;
            if (sm != null) sm.unregisterListener(this);
            samples.clear(); environment.clear();
            stopAcoustic();
            thread.quitSafely();
        }
    }
    private void cancelActive(String reason) {
        synchronized (guard) { if (active != null) { Probe p = active; p.handler.post(() -> p.finish(reason)); } }
    }

    // A physical ID seen once is not proof that an output is still delivering
    // its own frames. Keep timestamps only. Camera2 can deliver metadata before
    // or after ImageReader, and two lenses can share a sensor timestamp.
    static final class ImageEvidence {
        static final long MAX_AGE_NS = 200_000_000L;
        private final long[] sensor = new long[32];
        private final long[] arrival = new long[sensor.length];
        private int next;

        void record(long timestamp, long receivedNs) {
            sensor[next] = timestamp;
            arrival[next] = receivedNs;
            next = (next + 1) % sensor.length;
        }

        static boolean fresh(long timestamp, long now) {
            return timestamp > 0 && now >= timestamp && now - timestamp <= MAX_AGE_NS;
        }

        boolean matched(long now, boolean realtime, Map<Long, ?> metadata) {
            for (int i = 1; i <= sensor.length; i++) {
                int index = (next + sensor.length - i) % sensor.length;
                if (!fresh(arrival[index], now)) break;
                long ts = sensor[index];
                if (ts > 0 && (!realtime || fresh(ts, now)) && metadata.containsKey(ts)) return true;
            }
            return false;
        }
    }

    // One per-stream buffer and metadata index; the same implementation is used
    // for single, dual and triple configurations. No additional DSP or raw image retention.
    private static final class LensCapture {
        final String physicalId, ownerId;
        final CameraCharacteristics characteristics;
        final Size size;
        final JSArray frames = new JSArray();
        final Map<Long,JSObject> metadata = new LinkedHashMap<>();
        final ImageEvidence evidence = new ImageEvidence();
        final boolean realtime;
        boolean disabled;
        ImageReader reader;
        long firstTimestamp,lastTimestamp,lastReceivedNs;
        int count,gaps,results,confirmedResults;
        LensCapture(String physicalId,CameraCharacteristics c,Size size,String ownerId){
            this.physicalId=physicalId;this.ownerId=ownerId;this.characteristics=c;this.size=size;
            Integer source=c.get(CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE);
            realtime=source!=null && source==CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE_REALTIME;
        }
        boolean hasCurrentIdentity(long now){
            return !disabled && (physicalId==null || evidence.matched(now,realtime,metadata));
        }
        void observeResult(CaptureResult result){
            results++;
            Long ts=result.get(CaptureResult.SENSOR_TIMESTAMP);
            Integer ae=result.get(CaptureResult.CONTROL_AE_STATE),awb=result.get(CaptureResult.CONTROL_AWB_STATE);
            boolean aeLock=Boolean.TRUE.equals(result.get(CaptureResult.CONTROL_AE_LOCK));
            boolean awbLock=Boolean.TRUE.equals(result.get(CaptureResult.CONTROL_AWB_LOCK));
            if(aeLock&&awbLock&&ae!=null&&ae==CaptureResult.CONTROL_AE_STATE_LOCKED&&awb!=null&&awb==CaptureResult.CONTROL_AWB_STATE_LOCKED)confirmedResults++;
            if(ts!=null && metadata.size()>=MAX_FRAMES*2)metadata.remove(metadata.keySet().iterator().next());
            if(ts!=null)metadata.put(ts,new JSObject()
                .put("exposureNs",result.get(CaptureResult.SENSOR_EXPOSURE_TIME))
                .put("iso",result.get(CaptureResult.SENSOR_SENSITIVITY))
                .put("frameDurationNs",result.get(CaptureResult.SENSOR_FRAME_DURATION))
                .put("flashState",result.get(CaptureResult.FLASH_STATE))
                .put("flashMode",result.get(CaptureResult.FLASH_MODE))
                .put("focus",result.get(CaptureResult.LENS_FOCUS_DISTANCE))
                .put("aeState",ae).put("awbState",awb).put("aeLocked",aeLock).put("awbLocked",awbLock));
        }
        boolean converged(CaptureResult result){
            Integer ae=result.get(CaptureResult.CONTROL_AE_STATE),awb=result.get(CaptureResult.CONTROL_AWB_STATE);
            return ae!=null&&ae==CaptureResult.CONTROL_AE_STATE_CONVERGED&&awb!=null&&awb==CaptureResult.CONTROL_AWB_STATE_CONVERGED;
        }
        void observeImage(Image image){
            long ts=image.getTimestamp();
            if(ts<=0||(count>0&&ts<=lastTimestamp))return;
            Image.Plane[] p=image.getPlanes();
            if(p.length!=3)return;
            double[] y=planeStats(p[0],image.getWidth(),image.getHeight(),4);
            double[] u=planeStats(p[1],(image.getWidth()+1)/2,(image.getHeight()+1)/2,2);
            double[] v=planeStats(p[2],(image.getWidth()+1)/2,(image.getHeight()+1)/2,2);
            if(y==null||u==null||v==null)return;
            if(count==0)firstTimestamp=ts;else if(ts-lastTimestamp>100_000_000L)gaps++;
            lastTimestamp=ts;lastReceivedNs=SystemClock.elapsedRealtimeNanos();count++;
            if(physicalId!=null)evidence.record(ts,lastReceivedNs);
            if(frames.length()>=MAX_FRAMES)frames.remove(0);
            frames.put(new JSObject().put("timestampNs",Long.toString(ts))
                .put("receivedElapsedNs",Long.toString(lastReceivedNs))
                .put("y",y[0]).put("u",u[0]).put("v",v[0])
                .put("yNearBlackFraction",y[1]).put("yNearWhiteFraction",y[2]));
        }
        JSObject report(){
            int matched=0,locked=0;
            for(int i=0;i<frames.length();i++)try{
                JSObject frame=(JSObject)frames.getJSONObject(i);
                JSObject m=metadata.get(Long.parseLong(frame.getString("timestampNs")));
                if(m!=null){frame.put("metadata",m);matched++;
                    if(m.optBoolean("aeLocked")&&m.optBoolean("awbLocked")&&
                        m.optInt("aeState",-1)==CaptureResult.CONTROL_AE_STATE_LOCKED&&m.optInt("awbState",-1)==CaptureResult.CONTROL_AWB_STATE_LOCKED)locked++;}
            }catch(Exception ignored){}
            return new JSObject().put("physicalId",physicalId).put("width",size.getWidth()).put("height",size.getHeight())
                .put("frames",frames).put("frameCount",count).put("matchedMetadataFrames",matched)
                .put("fpsMeasured",count>1&&lastTimestamp>firstTimestamp?(count-1)*1e9/(lastTimestamp-firstTimestamp):0)
                .put("gapsOver100Ms",gaps).put("captureResults",results).put("confirmedLockFrames",locked)
                .put("confirmedLockResults",confirmedResults)
                .put("cameraTimestampSource",characteristics.get(CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE));
        }
    }

    private static double[] planeStats(Image.Plane plane,int width,int height,int stride){
        ByteBuffer buf=plane.getBuffer();int base=buf.position(),n=0,low=0,high=0;long sum=0;
        int rowStride=plane.getRowStride(),pixelStride=plane.getPixelStride();
        for(int y=0;y<height;y+=stride)for(int x=0;x<width;x+=stride){
            int index=base+y*rowStride+x*pixelStride;
            if(index<base||index>=buf.limit())continue;
            int value=buf.get(index)&255;sum+=value;n++;if(value<=16)low++;if(value>=235)high++;
        }
        return n>0?new double[]{(double)sum/n,(double)low/n,(double)high/n}:null;
    }

    // Preserve plane padding and interleaved chroma. The common 1:1 Y plane
    // goes through a bulk copy instead of 76,800 individual buffer lookups.
    static boolean copyPlane(ByteBuffer source, int rowStride, int pixelStride, int sw, int sh,
                             byte[] out, int offset, int w, int h) {
        if (sw <= 0 || sh <= 0 || w <= 0 || h <= 0 || rowStride <= 0 || pixelStride <= 0 ||
            offset < 0 || offset + (long) w * h > out.length) return false;
        ByteBuffer buffer=source.duplicate();
        int base=buffer.position();
        if (base + (long)(sh-1)*rowStride + (long)(sw-1)*pixelStride >= buffer.limit()) return false;
        if (pixelStride == 1 && sw == w && sh == h) {
            if(rowStride==w) buffer.get(out,offset,w*h);
            else for(int y=0;y<h;y++) {
                buffer.position(base+y*rowStride);
                buffer.get(out,offset+y*w,w);
            }
        } else {
            for(int y=0;y<h;y++) {
                int row=base+(y*sh/h)*rowStride;
                for(int x=0;x<w;x++) out[offset++]=buffer.get(row+(x*sw/w)*pixelStride);
            }
        }
        return true;
    }

    private static byte[] packYuv(Image image,int width,int height) {
        Image.Plane[] planes=image.getPlanes();
        if(planes.length!=3 || image.getWidth()<2 || image.getHeight()<2) return null;
        byte[] out=new byte[width*height*3/2];
        int offset=0;
        for(int i=0;i<3;i++){
            Image.Plane plane=planes[i]; ByteBuffer buffer=plane.getBuffer();
            int w=i==0?width:width/2, h=i==0?height:height/2;
            int sw=i==0?image.getWidth():(image.getWidth()+1)/2;
            int sh=i==0?image.getHeight():(image.getHeight()+1)/2;
            if(!copyPlane(buffer,plane.getRowStride(),plane.getPixelStride(),sw,sh,out,offset,w,h))return null;
            offset+=w*h;
        }
        return out;
    }

    private final class Probe implements SensorEventListener {
        final PluginCall call;
        final CameraManager cm;
        final String id;
        final CameraCharacteristics characteristics;
        final List<LensCapture> lenses;
        final Set<String> observedPhysicalIds=new HashSet<>();
        final boolean torch,fixedFps;
        final HandlerThread thread=new HandlerThread("BioBeat-Camera2-probe");
        final Handler handler;
        final SensorManager sm=(SensorManager)getContext().getSystemService(Context.SENSOR_SERVICE);
        final Map<Integer,JSObject> sensorStats=new HashMap<>();
        CameraDevice device;
        CameraCaptureSession session;
        final Map<String,CameraDevice> extraDevices=new LinkedHashMap<>();
        final Map<String,CameraCaptureSession> extraSessions=new LinkedHashMap<>();
        final Set<String> pendingExtra=new HashSet<>();
        int configuredExtras;
        boolean mainClosed;
        volatile long lastReadNs;
        CaptureRequest.Builder request;
        volatile boolean done;
        boolean requestedLock,opening;
        final String liveToken;
        volatile JSObject latestLiveFrame;
        boolean liveResolved, contactLock;
        long liveSensorAnchor, liveElapsedAnchor;
        int liveRevision;
        long logicalFlashObservedNs, logicalFlashSensorNs;
        final boolean logicalRealtime;
        Integer logicalFlashMode, logicalFlashState;
        boolean matchesLive(String token) { return liveToken != null && liveToken.equals(token); }

        void setContactLock(boolean lock) {
            if (done || liveToken == null || contactLock == lock) return;
            contactLock = lock;
            if (!lock && requestedLock && session != null && request != null) {
                try {
                    request.set(CaptureRequest.CONTROL_AE_LOCK,false);
                    request.set(CaptureRequest.CONTROL_AWB_LOCK,false);
                    session.setRepeatingRequest(request.build(),captureCallback,handler);
                    requestedLock=false;
                    liveRevision++;
                } catch(Exception e) { finish("unlock_failed"); }
            }
        }

        JSObject torchEvidence(long now) {
            boolean fresh=ImageEvidence.fresh(logicalFlashObservedNs,now);
            return new JSObject().put("source","logical-capture-result")
                .put("ageMs",fresh?(now-logicalFlashObservedNs)/1e6:null)
                .put("mode",logicalFlashMode).put("state",logicalFlashState)
                .put("confirmed",fresh && logicalFlashMode!=null && logicalFlashMode==CaptureResult.FLASH_MODE_TORCH
                    && logicalFlashState!=null && logicalFlashState==CaptureResult.FLASH_STATE_FIRED);
        }

        void publishLive(Image image, LensCapture lens) {
            long received = SystemClock.elapsedRealtimeNanos();
            if(lastReadNs>0 && received-lastReadNs>2_000_000_000L)return; // tolerar pausas de WebView/GC sin cortar el flujo
            long sensor = image.getTimestamp();
            if(sensor <= 0 || !lens.hasCurrentIdentity(received)) return;
            if(liveSensorAnchor == 0) {liveSensorAnchor=sensor; liveElapsedAnchor=received;}
            long mapped=lens.realtime?sensor:liveElapsedAnchor+(sensor-liveSensorAnchor);
            if(mapped > received+50_000_000L || received-mapped > 1_000_000_000L) mapped = received;
            byte[] packed=packYuv(image,320,240);
            if(packed==null) return;
            JSArray auxiliary=new JSArray();
            for(LensCapture other:lenses) if(other!=lens && other.hasCurrentIdentity(received) && other.frames.length()>0) {
                JSONObject latest=other.frames.optJSONObject(other.frames.length()-1);
                if(latest!=null) {
                    try {
                        long age=received-Long.parseLong(latest.getString("receivedElapsedNs"));
                        if(age>=0 && age<=150_000_000L) auxiliary.put(new JSObject().put("physicalId",other.physicalId==null?other.ownerId:other.physicalId).put("sample",latest).put("ageMs",age/1e6));
                    } catch(Exception ignored){}
                }
            }
            // Export bounded, independent photometry from each physical sensor.
            // Sensor timestamps preserve per-lens cadence; elapsed receive time is
            // used only for freshness, never as proof of cross-sensor phase.
            JSArray lensSamples=new JSArray();
            for(LensCapture stream:lenses){
                if(!stream.hasCurrentIdentity(received))continue;
                JSArray batch=new JSArray();
                for(int i=Math.max(0,stream.frames.length()-12);i<stream.frames.length();i++){
                    JSONObject sample=stream.frames.optJSONObject(i);
                    if(sample==null)continue;
                    try{
                        long age=received-Long.parseLong(sample.getString("receivedElapsedNs"));
                        if(age>=0 && age<=1_000_000_000L)batch.put(sample);
                    }catch(Exception ignored){}
                }
                lensSamples.put(new JSObject()
                    .put("id",stream.physicalId==null?stream.ownerId:stream.physicalId)
                    .put("width",stream.size.getWidth()).put("height",stream.size.getHeight())
                    .put("samples",batch));
            }
            latestLiveFrame=new JSObject().put("sessionId",liveToken).put("sequence",lens.count)
                .put("sensorNs",Long.toString(sensor)).put("elapsedMs",mapped/1e6)
                .put("receivedElapsedMs",received/1e6).put("clock",lens.realtime?"sensor-realtime":"sensor-relative")
                .put("width",320).put("height",240).put("yuv",Base64.encodeToString(packed,Base64.NO_WRAP))
                .put("cameraId",id).put("physicalId",lens.physicalId).put("revision",liveRevision)
                .put("torchRequested",torch).put("torchEvidence",torchEvidence(received)).put("metadata",lens.metadata.get(sensor))
                .put("auxiliary",auxiliary).put("lensSamples",lensSamples);
        }
        long started;
        final Runnable openTimeout=()->finish("open_timeout");
        final Runnable captureTimeout=()->finish("complete");
        final Runnable thermalCheck=new Runnable(){
            @Override public void run(){
                if(done)return;
                if(tooHot())finish("thermal_limit");else handler.postDelayed(this,500);
            }
        };
        Probe(PluginCall call,CameraManager cm,String id,CameraCharacteristics c,List<LensCapture> lenses,boolean torch,String liveToken){
            this.call=call;this.cm=cm;this.id=id;this.characteristics=c;this.lenses=lenses;this.torch=torch;this.liveToken=liveToken;
            Integer source=c.get(CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE);
            logicalRealtime=source!=null && source==CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE_REALTIME;
            boolean fixed=fixed30(c);
            for(LensCapture lens:lenses)if(id.equals(lens.ownerId))fixed=fixed&&fixed30(lens.characteristics);
            fixedFps=fixed;thread.start();handler=new Handler(thread.getLooper());
        }
        void begin(){
            handler.post(()->{
                if(done)return;
                started=SystemClock.elapsedRealtimeNanos();
                try{
                    for(LensCapture lens:lenses){
                        lens.reader=ImageReader.newInstance(lens.size.getWidth(),lens.size.getHeight(),ImageFormat.YUV_420_888,3);
                        lens.reader.setOnImageAvailableListener(source->{
                            if(done)return;
                            try(Image image=source.acquireLatestImage()){if(image!=null&&!done&&!lens.disabled){int before=lens.count;lens.observeImage(image);if(liveToken!=null&&lens==lenses.get(0)&&lens.count>before)publishLive(image,lens);}}
                            catch(Exception e){
                                if(done || lens.disabled)return;
                                CameraDevice extra=extraDevices.get(lens.ownerId);
                                if(extra!=null)auxiliaryFailed(lens.ownerId,extra,"extra_image_error");
                                else finish("image_error");
                            }
                        },handler);
                    }
                    if(liveToken==null) for(int type:registerAuxiliarySensors(sm,this,handler)){
                        Sensor s=sm.getDefaultSensor(type);
                        sensorStats.put(type,new JSObject().put("type",type).put("name",s.getName()).put("count",0));
                    }
                    opening=true;
                    cm.openCamera(id,new CameraDevice.StateCallback(){
                        @Override public void onOpened(CameraDevice camera){opening=false;device=camera;if(done)camera.close();else openExtras();}
                        @Override public void onDisconnected(CameraDevice camera){opening=false;device=camera;if(done)camera.close();else finish("disconnected");}
                        @Override public void onError(CameraDevice camera,int error){opening=false;device=camera;if(done)camera.close();else finish("camera_error_"+error);}
                        @Override public void onClosed(CameraDevice camera){if(done){mainClosed=true;maybeRelease();}}
                    },handler);
                    handler.postDelayed(openTimeout,OPEN_TIMEOUT_MS);
                    handler.postDelayed(thermalCheck,500);
                }catch(Exception e){opening=false;finish("open_failed");}
            });
        }
        // After startup a lost independent camera must not stop the rear PPG.
        // Keep device ownership until onClosed so a retry cannot race the HAL.
        void auxiliaryFailed(String extra, CameraDevice cam, String reason) {
            pendingExtra.remove(extra);
            extraDevices.put(extra, cam);
            for (LensCapture lens : lenses) if (extra.equals(lens.ownerId)) lens.disabled = true;
            CameraCaptureSession failed = extraSessions.remove(extra);
            if (failed != null) failed.close();
            cam.close();
            if (!liveResolved) finish(reason);
        }
        void openExtras(){
            for(LensCapture lens:lenses)if(!id.equals(lens.ownerId)&&!extraDevices.containsKey(lens.ownerId)){
                final String extra=lens.ownerId;
                pendingExtra.add(extra);
                try{
                    cm.openCamera(extra,new CameraDevice.StateCallback(){
                        @Override public void onOpened(CameraDevice cam){
                            pendingExtra.remove(extra);extraDevices.put(extra,cam);
                            if(done){cam.close();return;}openExtras();
                        }
                        @Override public void onDisconnected(CameraDevice cam){
                            auxiliaryFailed(extra,cam,"extra_disconnected_"+extra);
                        }
                        @Override public void onError(CameraDevice cam,int error){
                            auxiliaryFailed(extra,cam,"extra_error_"+extra+"_"+error);
                        }
                        @Override public void onClosed(CameraDevice cam){
                            extraDevices.remove(extra);pendingExtra.remove(extra);if(done)maybeRelease();
                        }
                    },handler);
                }catch(Exception e){pendingExtra.remove(extra);finish("extra_open_failed_"+extra);}
                return;
            }
            configure();
            for(Map.Entry<String,CameraDevice> entry:new ArrayList<>(extraDevices.entrySet()))configureExtra(entry.getKey(),entry.getValue());
        }
        void configureExtra(String extra,CameraDevice cam){
            try{
                LensCapture lens=null;for(LensCapture item:lenses)if(extra.equals(item.ownerId))lens=item;
                if(lens==null){finish("extra_missing");return;}
                final LensCapture stream=lens;
                cam.createCaptureSession(Collections.singletonList(stream.reader.getSurface()),new CameraCaptureSession.StateCallback(){
                    @Override public void onConfigured(CameraCaptureSession configured){
                        if(done){configured.close();return;}
                        extraSessions.put(extra,configured);
                        try{
                            CaptureRequest.Builder b=cam.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
                            b.addTarget(stream.reader.getSurface());
                            b.set(CaptureRequest.CONTROL_AE_MODE,CaptureRequest.CONTROL_AE_MODE_ON);
                            b.set(CaptureRequest.CONTROL_AWB_MODE,CaptureRequest.CONTROL_AWB_MODE_AUTO);
                            configured.setRepeatingRequest(b.build(),new CameraCaptureSession.CaptureCallback(){
                                @Override public void onCaptureCompleted(CameraCaptureSession session,CaptureRequest req,TotalCaptureResult result){if(!done)stream.observeResult(result);}
                            },handler);
                            configuredExtras++;resolveLiveIfReady();
                        }catch(Exception e){finish("extra_request_failed_"+extra);}
                    }
                    @Override public void onConfigureFailed(CameraCaptureSession failed){failed.close();finish("extra_configuration_failed_"+extra);}
                },handler);
            }catch(Exception e){finish("extra_configuration_failed_"+extra);}
        }
        boolean primaryConfigured;
        void resolveLiveIfReady(){
            if(done||liveToken==null||liveResolved||!primaryConfigured||configuredExtras!=extraDevices.size())return;
            handler.removeCallbacks(openTimeout);liveResolved=true;
            call.resolve(new JSObject().put("sessionId",liveToken).put("cameraId",id));
        }
        void maybeRelease(){
            if(done&&!opening&&(device==null||mainClosed)&&extraDevices.isEmpty()&&pendingExtra.isEmpty()){
                release();thread.quitSafely();
            }
        }
        void configure(){
            try{
                CameraCaptureSession.StateCallback callback=new CameraCaptureSession.StateCallback(){
                    @Override public void onConfigured(CameraCaptureSession configured){
                        if(done){configured.close();return;}
                        session=configured;
                        try{
                            request=device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
                            for(LensCapture lens:lenses)if(id.equals(lens.ownerId))request.addTarget(lens.reader.getSurface());
                            request.set(CaptureRequest.CONTROL_AE_MODE,CaptureRequest.CONTROL_AE_MODE_ON);
                            request.set(CaptureRequest.CONTROL_AWB_MODE,CaptureRequest.CONTROL_AWB_MODE_AUTO);
                            if(fixedFps)request.set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE,new Range<>(30,30));
                            request.set(CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE,CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE_OFF);
                            if(torch)request.set(CaptureRequest.FLASH_MODE,CaptureRequest.FLASH_MODE_TORCH);
                            session.setRepeatingRequest(request.build(),captureCallback,handler);
                            if(liveToken==null){handler.removeCallbacks(openTimeout);handler.postDelayed(captureTimeout,CAPTURE_MS);}
                            else {primaryConfigured=true;resolveLiveIfReady();}
                        }catch(Exception e){finish("configuration_error");}
                    }
                    @Override public void onConfigureFailed(CameraCaptureSession failed){failed.close();finish("configuration_failed");}
                };
                if(Build.VERSION.SDK_INT>=28&&lenses.get(0).physicalId!=null){
                    List<OutputConfiguration> outputs=new ArrayList<>();
                    for(LensCapture lens:lenses){
                        if(!id.equals(lens.ownerId))continue;
                        OutputConfiguration output=new OutputConfiguration(lens.reader.getSurface());
                        output.setPhysicalCameraId(lens.physicalId);outputs.add(output);
                    }
                    SessionConfiguration config=new SessionConfiguration(SessionConfiguration.SESSION_REGULAR,outputs,command->handler.post(command),callback);
                    // On API 29+ a driver may reject this exact stream configuration.
                    // UnsupportedOperationException is not evidence of support; actual configure is decisive.
                    if(Build.VERSION.SDK_INT>=29){
                        try{if(!device.isSessionConfigurationSupported(config)){finish("unsupported_combination");return;}}
                        catch(UnsupportedOperationException ignored){}
                    }
                    device.createCaptureSession(config);
                }else device.createCaptureSession(Collections.singletonList(lenses.get(0).reader.getSurface()),callback,handler);
            }catch(Exception e){finish("configuration_failed");}
        }
        final CameraCaptureSession.CaptureCallback captureCallback=new CameraCaptureSession.CaptureCallback(){
            @Override public void onCaptureCompleted(CameraCaptureSession s,CaptureRequest r,TotalCaptureResult result){
                if(done)return;
                Long timestamp=result.get(CaptureResult.SENSOR_TIMESTAMP);
                if(timestamp!=null && timestamp>logicalFlashSensorNs) {
                    logicalFlashSensorNs=timestamp;
                    logicalFlashMode=result.get(CaptureResult.FLASH_MODE);
                    logicalFlashState=result.get(CaptureResult.FLASH_STATE);
                    logicalFlashObservedNs=logicalRealtime?timestamp:SystemClock.elapsedRealtimeNanos();
                }
                boolean converged=true;
                for(LensCapture lens:lenses){
                    if(!id.equals(lens.ownerId))continue;
                    CaptureResult observed=result;
                    if(lens.physicalId!=null&&Build.VERSION.SDK_INT>=28){
                        observed=Build.VERSION.SDK_INT>=31
                            ?result.getPhysicalCameraTotalResults().get(lens.physicalId)
                            :result.getPhysicalCameraResults().get(lens.physicalId);
                        if(observed!=null)observedPhysicalIds.add(lens.physicalId);
                    }else if(Build.VERSION.SDK_INT>=29){
                        String activeId=result.get(CaptureResult.LOGICAL_MULTI_CAMERA_ACTIVE_PHYSICAL_ID);
                        if(activeId!=null)observedPhysicalIds.add(activeId);
                    }
                    if(observed==null){converged=false;continue;}
                    lens.observeResult(observed);converged=converged&&lens.converged(observed);
                }
                if(!requestedLock&&converged&&(liveToken==null||contactLock)&&Boolean.TRUE.equals(characteristics.get(CameraCharacteristics.CONTROL_AE_LOCK_AVAILABLE))&&
                    Boolean.TRUE.equals(characteristics.get(CameraCharacteristics.CONTROL_AWB_LOCK_AVAILABLE))){
                    requestedLock=true;
                    try{request.set(CaptureRequest.CONTROL_AE_LOCK,true);request.set(CaptureRequest.CONTROL_AWB_LOCK,true);
                        s.setRepeatingRequest(request.build(),this,handler); if(liveToken!=null)liveRevision++;}
                    catch(Exception ignored){}
                }
            }
        };
        @Override public void onSensorChanged(SensorEvent event){
            if(done)return;
            JSObject stat=sensorStats.get(event.sensor.getType());
            if(stat==null)return;
            int n=stat.optInt("count",0);
            if(n==0)stat.put("firstTimestampNs",Long.toString(event.timestamp));
            stat.put("lastTimestampNs",Long.toString(event.timestamp)).put("count",n+1);
            JSArray values=new JSArray();
            for(float value:event.values)if(Float.isFinite(value))values.put((Object)Float.valueOf(value));
            stat.put("latest",values);
        }
        @Override public void onAccuracyChanged(Sensor sensor,int accuracy){}
        void finish(String reason){
            if(done)return;done=true;
            handler.removeCallbacks(openTimeout);handler.removeCallbacks(captureTimeout);handler.removeCallbacks(thermalCheck);
            try{if(sm!=null)sm.unregisterListener(this);}catch(Exception ignored){}
            try{if(session!=null)session.close();}catch(Exception ignored){}
            try{if(device!=null)device.close();}catch(Exception ignored){}
            for(CameraCaptureSession extra:extraSessions.values())try{extra.close();}catch(Exception ignored){}
            for(CameraDevice extra:new ArrayList<>(extraDevices.values()))try{extra.close();}catch(Exception ignored){}
            for(LensCapture lens:lenses)try{if(lens.reader!=null)lens.reader.close();}catch(Exception ignored){}
            JSArray sensors=new JSArray(),observedIds=new JSArray(),streams=new JSArray();
            for(JSObject stat:sensorStats.values())sensors.put(stat);
            for(String observedId:observedPhysicalIds)observedIds.put(observedId);
            JSObject out=null;
            for(LensCapture lens:lenses){
                JSObject report=lens.report();streams.put(report);
                if(out==null)out=lens.report();
            }
            if(!opening&&device==null&&extraDevices.isEmpty()&&pendingExtra.isEmpty())release();
            if(out==null)out=new JSObject();
            out.put("cameraId",id).put("reason",reason).put("observedPhysicalIds",observedIds)
                .put("streams",streams).put("torchRequested",torch).put("fixed30Requested",fixedFps)
                .put("lockRequested",requestedLock).put("sensorClock","elapsedRealtimeNanos").put("sensors",sensors)
                .put("elapsedMs",(SystemClock.elapsedRealtimeNanos()-started)/1e6);
            if(Build.VERSION.SDK_INT>=28)out.put("syncType",characteristics.get(CameraCharacteristics.LOGICAL_MULTI_CAMERA_SENSOR_SYNC_TYPE));
            latestLiveFrame=null;
            if(liveToken==null) call.resolve(out);
            else if(!liveResolved) call.reject("Camera2: "+reason);
            maybeRelease();
        }
        void release(){synchronized(guard){if(active==this)active=null;}}
    }

}
