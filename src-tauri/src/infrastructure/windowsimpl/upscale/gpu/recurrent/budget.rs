use super::*;

// Times are milliseconds. Seed the ratios from the 1080p -> 4K and
// 720p -> 4K measurements, then scale them on the actual adapter.
pub(super) struct Budget {
    period: f32,
    costs: [f32; LEVELS],
    speed: f32,
    reserve: f32,
    current: Option<usize>,
    streak: i32,
    upgrade: usize,
    pub forced: Option<usize>,
}

impl Budget {
    pub fn new(fps: u32, width: u32, height: u32, scale: u32) -> Self {
        let (base, pixels) = if scale == 2 {
            (
                [0., 0.52, 0.68, 0.80, 1.1, 2.3, 2.7, 4.0, 7.2],
                1920. * 1080.,
            )
        } else {
            ([0., 1.1, 1.6, 2.5, 4.5, 0., 0., 0., 0.], 1280. * 720.)
        };
        let ratio = (width * height) as f32 / pixels;
        Self {
            period: 1000. / fps.clamp(24, 360) as f32,
            costs: base.map(|v| v * ratio),
            speed: 1.,
            reserve: 0.85,
            current: None,
            streak: 0,
            upgrade: 0,
            forced: None,
        }
    }

    pub fn latest(fps: u32, width: u32, height: u32, tensor: bool) -> Self {
        let mut budget = Self::new(fps, width, height, 2);
        // Start from relative layer costs. prepare() calibrates the 4-layer
        // time on the actual adapter, then dense frames update the estimate.
        budget.costs = [0.; LEVELS];
        budget.costs[1..4].copy_from_slice(if tensor {
            &[1., 1.4, 2.4]
        } else {
            &[1., 1.75, 4.]
        });
        budget
    }

    pub fn record(&mut self, level: usize, gpu: f32, cold: bool) {
        let estimate = self.costs[level];
        if estimate > 0. && gpu > 0. {
            let factor = (gpu / estimate).clamp(0.1, 128.);
            if cold {
                self.speed = factor;
            } else {
                // React faster to contention than to a brief lull.
                let rate = if factor > self.speed { 0.35 } else { 0.08 };
                self.speed += rate * (factor - self.speed);
            }
        }
    }

    pub fn submitted(&mut self, cpu: f32) {
        // Include callback delay, the readback and any Present backpressure.
        let sample = (cpu + 0.35).clamp(0.65, self.period * 0.8);
        self.reserve += (sample - self.reserve) * if sample > self.reserve { 0.2 } else { 0.04 };
    }

    pub fn choose_tensor(&mut self, dense: bool) -> usize {
        // CUDA processes the whole frame even on small edits. Only allow
        // downgrades on these frames to avoid oscillating during dialogue.
        self.select(true, dense, 3)
    }

    pub fn choose(&mut self, dense: bool, max: usize) -> usize {
        self.select(dense, dense, max)
    }

    fn select(&mut self, dense: bool, upgrade_allowed: bool, max: usize) -> usize {
        if let Some(level) = self.forced {
            self.current = Some(level);
            return level;
        }
        let fits = |level: usize, margin: f32| {
            self.costs[level] * self.speed * margin + self.reserve <= self.period
        };
        // Dense 1080p trials showed up to ~30% between median and
        // P95. Require more slack to upgrade than to stay at a level.
        let best = (1..=max).rev().find(|&i| fits(i, 1.32)).unwrap_or(1);
        let Some(old) = self.current else {
            self.current = Some(best);
            return best;
        };
        // Never change networks during a small edit. An upgrade needs
        // sustained headroom. A downgrade needs repeated deadline pressure.
        if !dense {
            return old;
        }
        if old > best && !fits(old, 1.18) {
            self.streak = self.streak.min(0) - 1;
        } else if !upgrade_allowed {
            self.streak = 0;
        } else if let Some(next) = (old + 1..=max).rev().find(|&i| fits(i, 1.42)) {
            // Promote only as far as every sample in the streak allowed.
            self.upgrade = if self.streak > 0 {
                self.upgrade.min(next)
            } else {
                next
            };
            self.streak = self.streak.max(0) + 1;
        } else {
            self.streak = 0;
        }
        if self.streak <= -2 || self.streak >= 24 {
            let selected = if self.streak > 0 { self.upgrade } else { best };
            self.streak = 0;
            self.current = Some(selected);
            selected
        } else {
            old
        }
    }

    pub fn current(&self) -> Option<usize> {
        self.current
    }
}

// Read after the following comparison's mandatory staging Map. Never
// poll or flush a query in the hot path. Timing is optional on older GPUs.
pub(super) struct Timer {
    interval: ID3D11Query,
    start: ID3D11Query,
    end: ID3D11Query,
    level: Option<(usize, f32)>,
}

impl Timer {
    pub fn new(device: &ID3D11Device) -> Result<Self> {
        let make = |kind| -> Result<ID3D11Query> {
            let mut result = None;
            unsafe {
                device.CreateQuery(
                    &D3D11_QUERY_DESC {
                        Query: kind,
                        MiscFlags: 0,
                    },
                    Some(&mut result),
                )?
            };
            result.context("missing timestamp query")
        };
        Ok(Self {
            interval: make(D3D11_QUERY_TIMESTAMP_DISJOINT)?,
            start: make(D3D11_QUERY_TIMESTAMP)?,
            end: make(D3D11_QUERY_TIMESTAMP)?,
            level: None,
        })
    }

    pub fn start(&mut self, ctx: &ID3D11DeviceContext, level: usize, fraction: f32) {
        self.level = Some((level, fraction));
        unsafe {
            ctx.Begin(&self.interval);
            ctx.End(&self.start);
        }
    }

    pub fn end(&self, ctx: &ID3D11DeviceContext) {
        unsafe {
            ctx.End(&self.end);
            ctx.End(&self.interval);
        }
    }

    pub fn read(&mut self, ctx: &ID3D11DeviceContext, budget: &mut Budget, cold: bool) {
        let Some((level, fraction)) = self.level.take() else {
            return;
        };
        let mut data = D3D11_QUERY_DATA_TIMESTAMP_DISJOINT::default();
        let (mut a, mut b) = (0u64, 0u64);
        let flags = D3D11_ASYNC_GETDATA_DONOTFLUSH.0 as u32;
        unsafe {
            if ctx
                .GetData(
                    &self.interval,
                    Some(std::ptr::addr_of_mut!(data).cast()),
                    std::mem::size_of_val(&data) as u32,
                    flags,
                )
                .is_err()
                || ctx
                    .GetData(
                        &self.start,
                        Some(std::ptr::addr_of_mut!(a).cast()),
                        8,
                        flags,
                    )
                    .is_err()
                || ctx
                    .GetData(&self.end, Some(std::ptr::addr_of_mut!(b).cast()), 8, flags)
                    .is_err()
            {
                return;
            }
        }
        if !data.Disjoint.as_bool() && data.Frequency > 0 && b > a && a > 0 {
            budget.record(
                level,
                (b - a) as f32 * 1000. / data.Frequency as f32 / fraction,
                cold,
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cuda_can_drop_but_not_raise_quality_during_dialogue() {
        let mut budget = Budget::latest(60, 1920, 1080, true);
        budget.record(1, 2., true);
        assert_eq!(budget.choose_tensor(true), 3);
        budget.record(3, 100., false);
        assert_eq!(budget.choose_tensor(false), 3);
        assert_eq!(budget.choose_tensor(false), 1);
        for _ in 0..100 {
            budget.record(1, 2., false);
            assert_eq!(budget.choose_tensor(false), 1);
        }
    }

    #[test]
    fn embedded_models_always_use_a_trained_depth() {
        for (ms, expected) in [(3., 3), (8., 2), (35., 1)] {
            let mut budget = Budget::latest(60, 1920, 1080, true);
            budget.record(1, ms, true);
            assert_eq!(budget.choose(true, 3), expected);
            budget.record(expected, 90., false);
            assert_eq!(budget.choose(false, 3), expected);
        }
        let mut d3d = Budget::latest(60, 1280, 720, false);
        d3d.record(1, 6., true);
        assert_eq!(d3d.choose(true, 3), 2);
    }

    #[test]
    fn recover_to_an_intermediate_level_when_the_highest_lacks_upgrade_margin() {
        let mut b = Budget::new(60, 1920, 1080, 2);
        b.record(1, 30., true);
        assert_eq!(b.choose(true, LEVELS - 1), 1);
        for _ in 0..23 {
            b.record(1, 0.85, true);
            assert_eq!(b.choose(true, LEVELS - 1), 1);
        }
        b.record(1, 0.52, false);
        assert_eq!(b.choose(true, LEVELS - 1), 7);
    }

    #[test]
    fn leave_headroom_for_variable_gpu_load() {
        let mut b = Budget::new(60, 1920, 1080, 2);
        b.record(1, 0.92, true);
        assert_eq!(b.choose(true, LEVELS - 1), 7);
        for _ in 0..60 {
            b.record(7, 6.4, false);
            assert_eq!(b.choose(true, LEVELS - 1), 7);
        }
    }

    #[test]
    fn use_pixel12_only_when_it_fits_the_budget() {
        let mut b = Budget::new(240, 1920, 1080, 2);
        b.record(1, 1.8, true);
        assert_eq!(b.choose(true, LEVELS - 1), 2);
        b.record(2, 4.0, false);
        assert_eq!(b.choose(false, LEVELS - 1), 2);
        assert_eq!(b.choose(true, LEVELS - 1), 2);
        assert_eq!(b.choose(true, LEVELS - 1), 1);
    }

    #[test]
    fn drop_the_spatial_guide_before_pixel12() {
        let mut b = Budget::new(240, 1920, 1080, 2);
        b.record(1, 1.3, true);
        assert_eq!(b.choose(true, LEVELS - 1), 3);
        b.record(3, 4.6, false);
        assert_eq!(b.choose(false, LEVELS - 1), 3);
        assert_eq!(b.choose(true, LEVELS - 1), 3);
        assert_eq!(b.choose(true, LEVELS - 1), 2);
    }

    #[test]
    fn keep_two_pass_cnn_even_when_over_budget() {
        let mut b = Budget::new(240, 1920, 1080, 2);
        b.record(1, 2.0, true);
        assert_eq!(b.choose(true, LEVELS - 1), 1);
        b.record(1, 6., false);
        assert_eq!(b.choose(true, LEVELS - 1), 1);
        assert_eq!(b.choose(true, LEVELS - 1), 1);
    }

    #[test]
    fn choose_by_cost_and_keep_the_same_model_across_partial_edits() {
        for (fps, level) in [(60, 8), (120, 7), (180, 6), (240, 5), (320, 4)] {
            let mut b = Budget::new(fps, 1920, 1080, 2);
            assert_eq!(b.choose(true, LEVELS - 1), level);
            b.record(1, 60., true);
            for _ in 0..50 {
                assert_eq!(b.choose(false, LEVELS - 1), level);
            }
            assert_eq!(b.choose(true, LEVELS - 1), level);
            assert_eq!(b.choose(true, LEVELS - 1), 1);
            b.record(1, 0.52, true);
            for _ in 0..23 {
                assert_eq!(b.choose(true, LEVELS - 1), 1);
            }
            assert_eq!(b.choose(true, LEVELS - 1), level);
        }
    }
}
