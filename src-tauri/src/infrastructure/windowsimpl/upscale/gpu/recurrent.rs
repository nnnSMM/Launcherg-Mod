use super::*;
use std::time::{Duration, Instant};

const WEIGHTS: &[u8; 25_984] = include_bytes!("../loop.bin");
const TILE: u32 = 64;
const STEPS: u32 = 8;
const HALO: u32 = STEPS + 1; // 3x3 encoder, eight 3x3 updates and pointwise RGB head

#[derive(Clone, Copy)]
struct Tile {
    // Exclusive end, in source pixels. Replaced after convergence.
    area: [u32; 4],
    depth: u32,
}

struct Plan {
    width: u32,
    height: u32,
    cols: u32,
    rows: u32,
    limit: u32,
    tiles: Vec<Tile>,
    jobs: Vec<[u32; 4]>,
}

impl Plan {
    fn new(width: u32, height: u32) -> Self {
        let (cols, rows) = (width.div_ceil(TILE), height.div_ceil(TILE));
        let count = (cols * rows) as usize;
        Self {
            width,
            height,
            cols,
            rows,
            limit: STEPS,
            tiles: vec![
                Tile {
                    area: [0; 4],
                    depth: STEPS
                };
                count
            ],
            jobs: Vec::with_capacity(count),
        }
    }

    fn invalidate(&mut self, [x0, y0, x1, y1]: [u32; 4]) {
        let left = x0.saturating_sub(HALO);
        let top = y0.saturating_sub(HALO);
        let right = (x1 + HALO).min(self.width);
        let bottom = (y1 + HALO).min(self.height);
        for row in top / TILE..bottom.div_ceil(TILE) {
            for col in left / TILE..right.div_ceil(TILE) {
                let tile = &mut self.tiles[(row * self.cols + col) as usize];
                let mut area = [
                    left.max(col * TILE),
                    top.max(row * TILE),
                    right.min((col + 1) * TILE),
                    bottom.min((row + 1) * TILE),
                ];
                if tile.depth < self.limit {
                    for i in 0..2 {
                        area[i] = area[i].min(tile.area[i]);
                        area[i + 2] = area[i + 2].max(tile.area[i + 2]);
                    }
                }
                tile.area = area;
                tile.depth = 0;
            }
        }
    }

    fn ready(&self, i: usize, depth: u32) -> bool {
        if depth <= 1 {
            return true;
        }
        let (x, y) = (i as u32 % self.cols, i as u32 / self.cols);
        (y.saturating_sub(1)..=(y + 1).min(self.rows - 1)).all(|row| {
            (x.saturating_sub(1)..=(x + 1).min(self.cols - 1))
                .all(|col| self.tiles[(row * self.cols + col) as usize].depth >= depth)
        })
    }

    fn next(&mut self, scale: u32) -> u32 {
        // Fresh edits always go first. Otherwise finish the deepest ready
        // regions so repeated blinking cannot starve the distant background.
        self.jobs.clear();
        let mut selected = None;
        for (i, t) in self.tiles.iter().enumerate() {
            if t.depth == 0 {
                selected = Some(0);
                break;
            }
            if t.depth < self.limit && t.depth > selected.unwrap_or(0) && self.ready(i, t.depth) {
                selected = Some(t.depth);
            }
        }
        let Some(depth) = selected else {
            return 0;
        };
        let step = depth + 1;
        for i in 0..self.tiles.len() {
            if self.tiles[i].depth != depth || !self.ready(i, depth) {
                continue;
            }
            let tile = &mut self.tiles[i];
            let [x, y, r, b] = tile.area;
            self.jobs
                .push([x, y, (r - x) | scale << 16, (b - y) | step << 16]);
            tile.depth = step;
        }
        step
    }

    fn pending(&mut self, step: u32, late: bool) -> bool {
        // Keep a common ceiling until the next complete reset. A local edit
        // must never revive a frozen background or read uncomputed states.
        if step == 4 && late {
            self.limit = 4;
        }
        self.tiles.iter().any(|t| t.depth < self.limit)
    }

    fn begin_frame(&mut self) {
        if self.limit < STEPS && self.tiles.iter().all(|t| t.depth == 0) {
            self.limit = STEPS;
            self.invalidate([0, 0, self.width, self.height]);
        }
    }
}

pub(super) struct Recurrent {
    plan: Plan,
    scale: u32,
    previous: Texture,
    bounds: Texture,
    readback: ID3D11Texture2D,
    states: Vec<Texture>,
    buffers: [Option<ID3D11Buffer>; 2],
    compare: ID3D11ComputeShader,
    encode: ID3D11ComputeShader,
    advance: ID3D11ComputeShader,
    changed: Option<Instant>,
    due: Option<Instant>,
}

impl Recurrent {
    pub(super) fn new(device: &ID3D11Device, width: u32, height: u32, scale: u32) -> Result<Self> {
        let plan = Plan::new(width, height);
        let bytes = width as u64 * height as u64 * (32 * 9 + 8 + 8 * scale as u64 * scale as u64);
        ensure!(
            matches!(scale, 2 | 3) && plan.tiles.len() <= 4096 && bytes <= 768 * 1024 * 1024,
            "recurrent state exceeds GPU budget"
        );
        let previous = Texture::new(device, width, height, DXGI_FORMAT_B8G8R8A8_UNORM, 1, false)?;
        let bounds = Texture::new(device, plan.cols, plan.rows, DXGI_FORMAT_R32_UINT, 1, true)?;
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        let mut readback = None;
        let mut buffers = [None, None];
        unsafe {
            bounds.data.GetDesc(&mut desc);
            desc.Usage = D3D11_USAGE_STAGING;
            desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
            desc.BindFlags = 0;
            device.CreateTexture2D(&desc, None, Some(&mut readback))?;
            let constants = D3D11_BUFFER_DESC {
                ByteWidth: WEIGHTS.len() as u32,
                Usage: D3D11_USAGE_IMMUTABLE,
                BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32,
                ..Default::default()
            };
            let data = D3D11_SUBRESOURCE_DATA {
                pSysMem: WEIGHTS.as_ptr().cast(),
                ..Default::default()
            };
            device.CreateBuffer(&constants, Some(&data), Some(&mut buffers[0]))?;
            let work = D3D11_BUFFER_DESC {
                ByteWidth: (plan.tiles.len() * 16) as u32,
                Usage: D3D11_USAGE_DYNAMIC,
                CPUAccessFlags: D3D11_CPU_ACCESS_WRITE.0 as u32,
                ..constants
            };
            device.CreateBuffer(&work, None, Some(&mut buffers[1]))?;
        }
        let states = (0..=STEPS)
            .map(|_| {
                Texture::new(
                    device,
                    width,
                    height,
                    DXGI_FORMAT_R16G16B16A16_FLOAT,
                    4,
                    true,
                )
            })
            .collect::<Result<Vec<_>>>()?;
        let shader = |code: &[u8]| -> Result<_> {
            let mut value = None;
            unsafe { device.CreateComputeShader(code, None, Some(&mut value))? };
            value.context("missing recurrent compute shader")
        };
        Ok(Self {
            plan,
            scale,
            previous,
            bounds,
            states,
            buffers,
            readback: readback.context("tile readback")?,
            compare: shader(shader!("compare"))?,
            encode: shader(shader!("encode"))?,
            advance: shader(shader!("advance"))?,
            changed: None,
            due: None,
        })
    }

    fn changes(&mut self, ctx: &ID3D11DeviceContext, input: &Texture) -> Result<bool> {
        let plan = &mut self.plan;
        if self.changed.is_none() {
            plan.invalidate([0, 0, plan.width, plan.height]);
            return Ok(true);
        }
        let mut changed = false;
        unsafe {
            ctx.CSSetShader(&self.compare, None);
            ctx.CSSetShaderResources(0, Some(&[input.srv.clone(), self.previous.srv.clone()]));
            ctx.CSSetUnorderedAccessViews(0, 1, Some(&self.bounds.uav), None);
            ctx.Dispatch(plan.cols, plan.rows, 1);
            ctx.CSSetUnorderedAccessViews(0, 1, Some(&None), None);
            ctx.CSSetShaderResources(0, Some(&[None, None]));
            // Only the packed rectangles leave GPU memory (960 bytes at 720p).
            ctx.CopyResource(&self.readback, &self.bounds.data);
            let mut map = D3D11_MAPPED_SUBRESOURCE::default();
            ctx.Map(&self.readback, 0, D3D11_MAP_READ, 0, Some(&mut map))?;
            for row in 0..plan.rows {
                let words = map
                    .pData
                    .cast::<u8>()
                    .add((row * map.RowPitch) as usize)
                    .cast::<u32>();
                for col in 0..plan.cols {
                    let word = *words.add(col as usize);
                    if word == 0 {
                        continue;
                    }
                    changed = true;
                    let (x, y) = (col * TILE, row * TILE);
                    plan.invalidate([
                        x + (word & 63),
                        y + ((word >> 6) & 63),
                        x + ((word >> 12) & 63) + 1,
                        y + ((word >> 18) & 63) + 1,
                    ]);
                }
            }
            ctx.Unmap(&self.readback, 0);
        }
        Ok(changed)
    }

    pub(super) fn accept(
        &mut self,
        ctx: &ID3D11DeviceContext,
        frame: &ID3D11Texture2D,
        crop: &D3D11_BOX,
        input: &mut Texture,
        residual: &Texture,
    ) -> Result<bool> {
        std::mem::swap(input, &mut self.previous);
        unsafe {
            ctx.CopySubresourceRegion(&input.data, 0, 0, 0, 0, frame, 0, Some(crop));
        }
        if !self.changes(ctx, input)? {
            return Ok(false);
        }
        self.plan.begin_frame();
        let previous = self.changed.replace(Instant::now());
        let pending = self.due;
        self.refine(ctx, input, residual)?;
        // Bursts and fades reset this quiet period, leaving budget for the next capture.
        if self.plan.jobs.len() * 2 > self.plan.tiles.len()
            && previous.is_some_and(|t| t.elapsed() < Duration::from_millis(60))
        {
            self.due = Some(Instant::now() + Duration::from_millis(35));
        } else if let Some(due) = pending {
            self.due = self.due.map(|next| next.min(due));
        }
        Ok(true)
    }

    pub(super) fn delay_ms(&self) -> u32 {
        self.due.map_or(30, |due| {
            due.saturating_duration_since(Instant::now())
                .as_millis()
                .min(30) as u32
        })
    }

    pub(super) fn refine(
        &mut self,
        ctx: &ID3D11DeviceContext,
        input: &Texture,
        residual: &Texture,
    ) -> Result<bool> {
        let step = self.plan.next(self.scale);
        if step == 0 {
            self.due = None;
            return Ok(false);
        }
        let jobs = &self.plan.jobs;
        let count = jobs.len() as u32;
        let (width, height) = jobs.iter().fold((0u32, 0u32), |(w, h), job| {
            (w.max(job[2] & 65535), h.max(job[3] & 65535))
        });
        let (groups_x, groups_y) = (width.div_ceil(16), height.div_ceil(8));
        let dst = &self.states[step as usize];
        let src = &self.states[step as usize - 1];
        let encoded = &self.states[0];
        unsafe {
            let mut map = D3D11_MAPPED_SUBRESOURCE::default();
            let work = self.buffers[1].as_ref().context("missing tile buffer")?;
            ctx.Map(work, 0, D3D11_MAP_WRITE_DISCARD, 0, Some(&mut map))?;
            std::ptr::copy_nonoverlapping(jobs.as_ptr(), map.pData.cast(), jobs.len());
            ctx.Unmap(work, 0);
            ctx.CSSetConstantBuffers(0, Some(&self.buffers));
            ctx.CSSetShaderResources(0, Some(std::slice::from_ref(&input.srv)));
            if step == 1 {
                ctx.CSSetShader(&self.encode, None);
                ctx.CSSetUnorderedAccessViews(0, 1, Some(&encoded.uav), None);
                ctx.Dispatch(groups_x, groups_y, count);
                ctx.CSSetUnorderedAccessViews(0, 1, Some(&None), None);
            }
            ctx.CSSetShader(&self.advance, None);
            ctx.CSSetShaderResources(1, Some(&[src.srv.clone(), encoded.srv.clone()]));
            let outputs = [dst.uav.clone(), residual.uav.clone()];
            ctx.CSSetUnorderedAccessViews(0, 2, Some(outputs.as_ptr()), None);
            ctx.Dispatch(groups_x, groups_y, count);
            ctx.CSSetUnorderedAccessViews(0, 2, Some([None, None].as_ptr()), None);
            ctx.CSSetShaderResources(0, Some(&[None, None, None]));
        }
        // The gain from 4 to 8 is small, particularly at 3x. Drop the last
        // four steps if the early exits already consumed most of the budget.
        let late = self.changed.is_some_and(|t| {
            t.elapsed() >= Duration::from_millis(if self.scale == 3 { 50 } else { 70 })
        });
        self.due = self
            .plan
            .pending(step, late)
            .then(|| Instant::now() + Duration::from_millis(7));
        Ok(step.is_power_of_two())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rgb_encoders_reject_uniform_input_and_heads_fit_the_shader() {
        let values: Vec<_> = WEIGHTS
            .chunks_exact(4)
            .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
            .collect();
        assert_eq!(values.len(), 2 * 432 + 9 * 16 * 16 + 4 * (4 + 9) * 16 * 4);
        assert!(values.iter().all(|w| w.is_finite()));
        for encoder in values[..864].chunks_exact(432) {
            for c in 0..48 {
                assert!((0..9).map(|k| encoder[k * 48 + c]).sum::<f32>().abs() < 1e-5);
            }
        }
    }

    #[test]
    fn tile_history_handles_crossing_edits_and_new_input_during_refinement() {
        let mut plan = Plan::new(144, 96);
        plan.invalidate([0, 0, 144, 96]);
        for i in 1..=STEPS {
            assert_eq!(plan.next(3), i);
        }
        assert_eq!(plan.next(3), 0);
        plan.invalidate([63, 63, 65, 65]);
        assert_eq!(plan.next(3), 1);
        assert_eq!(plan.jobs.len(), 4);
        assert_eq!(plan.jobs[0], [54, 54, 10 | 3 << 16, 10 | 1 << 16]);
        assert_eq!(plan.next(3), 2);
        plan.invalidate([143, 95, 144, 96]);
        assert_eq!(plan.next(3), 1);
        assert_eq!(plan.jobs, vec![[134, 86, 10 | 3 << 16, 10 | 1 << 16]]);
        for _ in 0..24 {
            if plan.next(3) == 0 {
                break;
            }
        }
        assert!(plan.tiles.iter().all(|t| t.depth == STEPS));
    }

    #[test]
    fn late_background_stays_frozen_across_local_edits_until_a_full_reset() {
        let mut plan = Plan::new(192, 128);
        plan.invalidate([0, 0, 192, 128]);
        for step in 1..=4 {
            assert_eq!(plan.next(3), step);
            assert_eq!(plan.pending(step, true), step != 4);
        }
        plan.invalidate([30, 30, 31, 31]);
        plan.begin_frame();
        for step in 1..=4 {
            assert_eq!(plan.next(3), step);
            assert_eq!(plan.jobs.len(), 1);
            assert_eq!(plan.jobs[0][2] & 65535, 19);
            assert_eq!(plan.pending(step, false), step != 4);
        }
        assert_eq!(plan.next(3), 0);
        plan.invalidate([1, 1, 191, 127]);
        plan.begin_frame();
        for step in 1..=STEPS {
            assert_eq!(plan.next(3), step);
        }
    }

    #[test]
    fn blinking_tile_does_not_block_static_background_or_read_unfinished_neighbours() {
        let mut plan = Plan::new(1280, 720);
        plan.invalidate([0, 0, 1280, 720]);
        assert_eq!(plan.next(3), 1);
        for _ in 0..48 {
            plan.invalidate([30, 30, 31, 31]);
            assert_eq!(plan.next(3), 1);
            plan.next(3);
            assert!(plan.tiles[1].depth <= plan.tiles[0].depth + 1);
        }
        assert_eq!(plan.tiles.last().unwrap().depth, STEPS);
    }
}
