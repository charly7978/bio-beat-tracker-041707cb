package com.biobeat.tracker;

import java.util.HashMap;
import java.util.Map;
import org.junit.Test;
import static org.junit.Assert.*;

public class ImageEvidenceTest {
    @Test public void identityRequiresRecentMatchingFrame() {
        NativeOpticalPlugin.ImageEvidence evidence = new NativeOpticalPlugin.ImageEvidence();
        Map<Long,Boolean> results = new HashMap<>();
        long ts = 980_000_000L, now = 1_000_000_000L;
        evidence.record(ts, now);
        assertFalse(evidence.matched(now, true, results));
        results.put(ts + 1, true);
        assertFalse(evidence.matched(now, true, results));
        results.put(ts, true);
        assertTrue(evidence.matched(now, true, results));
        assertFalse(evidence.matched(now - 1, false, results));
        assertFalse(evidence.matched(now + 181_000_000L, true, results));
        assertTrue(evidence.matched(now + 181_000_000L, false, results));
        assertFalse(evidence.matched(now + 201_000_000L, false, results));
    }

    @Test public void expiredSensorIdentityCannotBeReusedByAnotherLens() {
        NativeOpticalPlugin.ImageEvidence first = new NativeOpticalPlugin.ImageEvidence();
        NativeOpticalPlugin.ImageEvidence other = new NativeOpticalPlugin.ImageEvidence();
        Map<Long,Boolean> results = new HashMap<>();
        results.put(100L, true);
        first.record(100L, 110L);
        assertTrue(first.matched(120L, true, results));
        assertFalse(other.matched(120L, true, results));
        for (int i = 1; i <= 35; i++) first.record(100L + i, 110L + i);
        assertFalse(first.matched(150L, true, results));
    }
}
