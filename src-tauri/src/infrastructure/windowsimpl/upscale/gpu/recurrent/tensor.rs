//! Optional SM 8.9 kernels. All CUDA work runs on the render thread.
//! One render-thread context shares scratch buffers across all depths.
use super::*;
use std::ffi::c_void;
use windows::core::{Interface, PCSTR};
use windows::Win32::{
    Foundation::{FreeLibrary, HMODULE},
    System::LibraryLoader::{GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32},
};

type Handle = *mut c_void;
type DevicePtr = u64;
const NULL: Handle = std::ptr::null_mut();
const N: usize = 1920 * 1080;
const ROWS: usize = 96;
const DELAY: usize = 12;
const BAND: usize = ROWS - DELAY;
const FEATURES: usize = 1920 * ROWS;

const FRONT: usize = 28 * 32 * 4;
// Ten sets of Winograd filters and biases plus decoder and correction.
const fn parameter_bytes(depth: usize) -> usize {
    (depth - 2) * (16 * 32 * 32 + 32) * 2 + 15_104
}
const BUFFERS: [usize; 6] = [
    N * 4,
    FEATURES * 64,
    FEATURES * 64,
    FEATURES * 32,
    N * 16,
    parameter_bytes(12),
];
pub(super) fn buffer_bytes() -> u64 {
    (BUFFERS.iter().sum::<usize>() + parameter_bytes(4) + parameter_bytes(8)) as u64
}

struct Library(HMODULE);
impl Drop for Library {
    fn drop(&mut self) {
        unsafe {
            let _ = FreeLibrary(self.0);
        }
    }
}

macro_rules! driver {
    ($($name:ident($($param:ty),*)),+ $(,)?) => {
        #[allow(non_snake_case)]
        struct Api {
            $($name: unsafe extern "system" fn($($param),*) -> i32,)+
            _library: Library,
        }
        impl Api {
            fn load() -> Result<Self> {
                unsafe {
                    let lib = Library(LoadLibraryExW(windows::core::w!("nvcuda.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32)?);
                    Ok(Self {
                        $($name: {
                            let proc = GetProcAddress(lib.0, PCSTR(concat!(stringify!($name),"\0").as_ptr()))
                                .context(stringify!($name))?;
                            std::mem::transmute::<unsafe extern "system" fn() -> isize, unsafe extern "system" fn($($param),*) -> i32>(proc)
                        },)+
                        _library:lib,
                    })
                }
            }
        }
    }
}

driver! {
    cuInit(u32),
    cuD3D11GetDevices(*mut u32,*mut i32,u32,Handle,u32),
    cuCtxCreate_v2(*mut Handle,u32,i32),
    cuCtxDestroy_v2(Handle),
    cuCtxSynchronize(),
    cuModuleLoadData(*mut Handle,*const u8),
    cuModuleGetFunction(*mut Handle,Handle,*const u8),
    cuModuleGetGlobal_v2(*mut DevicePtr,*mut usize,Handle,*const u8),
    cuMemAlloc_v2(*mut DevicePtr,usize),
    cuMemcpyHtoD_v2(DevicePtr,*const u8,usize),
    cuGraphicsD3D11RegisterResource(*mut Handle,Handle,u32),
    cuGraphicsUnregisterResource(Handle),
    cuGraphicsMapResources(u32,*const Handle,Handle),
    cuGraphicsUnmapResources(u32,*const Handle,Handle),
    cuGraphicsSubResourceGetMappedArray(*mut Handle,Handle,u32,u32),
    cuMemcpy2DAsync_v2(*const Transfer,Handle),
    cuLaunchKernel(Handle,u32,u32,u32,u32,u32,u32,u32,Handle,*const *const c_void,Handle),
}

// CUDA_MEMCPY2D v2. A registered D3D11 Texture2D is a CUDA array, so each
// transfer stays on the GPU and specifies a pitch for the linear side only.
#[repr(C)]
struct Endpoint {
    x: usize,
    y: usize,
    kind: u32,
    host: Handle,
    device: DevicePtr,
    array: Handle,
    pitch: usize,
}
#[repr(C)]
struct Transfer {
    src: Endpoint,
    dst: Endpoint,
    width: usize,
    height: usize,
}
fn check(code: i32, what: &str) -> Result<()> {
    ensure!(code == 0, "CUDA: {what} ({code})");
    Ok(())
}

struct Variant {
    depth: i32,
    functions: [Handle; 4],
    parameters: DevicePtr,
}

pub(super) struct Tensor {
    api: Api,
    context: Handle,
    variants: Vec<Variant>,
    memory: [DevicePtr; 5],
    registrations: Vec<(ID3D11Texture2D, Handle)>,
}
impl Drop for Tensor {
    fn drop(&mut self) {
        unsafe {
            (self.api.cuCtxSynchronize)();
            for (_, handle) in &self.registrations {
                (self.api.cuGraphicsUnregisterResource)(*handle);
            }
            // The private context owns all allocations and the module.
            (self.api.cuCtxDestroy_v2)(self.context);
        }
    }
}

impl Tensor {
    #[cfg(feature = "local-upscale")]
    pub(super) fn new(
        device: &ID3D11Device,
        folder: &std::path::Path,
        depth: usize,
    ) -> Result<Self> {
        let mut model = Self::create(device)?;
        model.add(
            depth,
            &std::fs::read(folder.join("win96.cubin"))?,
            &std::fs::read(folder.join("weights.bin"))?,
        )?;
        Ok(model)
    }

    pub(super) fn embedded(device: &ID3D11Device) -> Result<Self> {
        let mut model = Self::create(device)?;
        macro_rules! add {
            ($depth:literal) => {
                model.add(
                    $depth,
                    include_bytes!(concat!("../../latest/sm89_", stringify!($depth), ".cubin")),
                    include_bytes!(concat!("../../latest/tensor", stringify!($depth), ".bin")),
                )?;
            };
        }
        add!(4);
        add!(8);
        add!(12);
        Ok(model)
    }

    fn create(device: &ID3D11Device) -> Result<Self> {
        let api = Api::load()?;
        let (mut count, mut index, mut context) = (0, 0, NULL);
        unsafe {
            check((api.cuInit)(0), "init")?;
            check(
                (api.cuD3D11GetDevices)(&mut count, &mut index, 1, device.as_raw(), 1),
                "adapter",
            )?;
            ensure!(count == 1, "expected one CUDA device");
            check((api.cuCtxCreate_v2)(&mut context, 0, index), "context")?;
        }
        let mut model = Self {
            api,
            context,
            variants: Vec::new(),
            memory: [0; 5],
            registrations: Vec::new(),
        };
        // The context was made current on this render thread by cuCtxCreate.
        // Tensor owns it and cannot be moved to a different thread.
        for (p, n) in model.memory.iter_mut().zip(BUFFERS) {
            unsafe {
                check((model.api.cuMemAlloc_v2)(p, n), "allocate")?;
            }
        }
        Ok(model)
    }

    fn add(&mut self, depth: usize, binary: &[u8], weights: &[u8]) -> Result<()> {
        let front = match depth {
            12 => c"front_w96",
            8 => c"front_w96_8",
            // Old checkpoint comparisons only, never an embedded candidate.
            #[cfg(feature = "local-upscale")]
            6 => c"front_w96_6",
            4 => c"front_w96_4",
            _ => anyhow::bail!("unsupported tensor depth"),
        };
        ensure!(
            weights.len() == FRONT + parameter_bytes(depth),
            "invalid tensor model"
        );
        let api = &self.api;
        let mut module = NULL;
        let mut functions = [NULL; 4];
        let mut parameters = 0;
        unsafe {
            check(
                (api.cuModuleLoadData)(&mut module, binary.as_ptr()),
                "load program",
            )?;
            for (p, key) in functions
                .iter_mut()
                .zip([c"encode", c"body", c"decode", c"finish"])
            {
                check(
                    (api.cuModuleGetFunction)(p, module, key.as_ptr().cast()),
                    "kernel",
                )?;
            }
            let (mut bias, mut len) = (0, 0);
            check(
                (api.cuModuleGetGlobal_v2)(&mut bias, &mut len, module, front.as_ptr().cast()),
                "constants",
            )?;
            ensure!(len == FRONT, "unexpected input kernel size");
            check(
                (api.cuMemcpyHtoD_v2)(bias, weights.as_ptr(), len),
                "upload encoder",
            )?;
            check(
                (api.cuMemAlloc_v2)(&mut parameters, parameter_bytes(depth)),
                "parameters",
            )?;
            check(
                (api.cuMemcpyHtoD_v2)(parameters, weights[len..].as_ptr(), weights.len() - len),
                "upload model",
            )?;
        }
        self.variants.push(Variant {
            depth: depth as i32,
            functions,
            parameters,
        });
        Ok(())
    }
    fn register(&mut self, texture: &Texture) -> Result<Handle> {
        for (resource, handle) in &self.registrations {
            if resource == &texture.data {
                return Ok(*handle);
            }
        }
        ensure!(
            self.registrations.len() < 3,
            "unexpected input texture change"
        );
        let mut p = NULL;
        unsafe {
            check(
                (self.api.cuGraphicsD3D11RegisterResource)(&mut p, texture.data.as_raw(), 0),
                "register D3D11 texture",
            )?;
        }
        self.registrations.push((texture.data.clone(), p));
        Ok(p)
    }
    fn copy(&self, handle: Handle, output: bool) -> Result<()> {
        let mut array = NULL;
        let (width, height, device) = if output {
            (3840 * 4, 2160, self.memory[4])
        } else {
            (1920 * 4, 1080, self.memory[0])
        };
        unsafe {
            check(
                (self.api.cuGraphicsSubResourceGetMappedArray)(&mut array, handle, 0, 0),
                "map texture",
            )?;
            let linear = Endpoint {
                x: 0,
                y: 0,
                kind: 2,
                host: NULL,
                device,
                array: NULL,
                pitch: width,
            };
            let texture = Endpoint {
                x: 0,
                y: 0,
                kind: 3,
                host: NULL,
                device: 0,
                array,
                pitch: 0,
            };
            let (src, dst) = if output {
                (linear, texture)
            } else {
                (texture, linear)
            };
            check(
                (self.api.cuMemcpy2DAsync_v2)(
                    &Transfer {
                        src,
                        dst,
                        width,
                        height,
                    },
                    NULL,
                ),
                "copy texture",
            )
        }
    }
    pub(super) fn run(&mut self, input: &Texture, output: &Texture, index: usize) -> Result<()> {
        let handles = [self.register(input)?, self.register(output)?];
        unsafe {
            check(
                (self.api.cuGraphicsMapResources)(2, handles.as_ptr(), NULL),
                "acquire textures",
            )?;
        }
        let result = self
            .copy(handles[0], false)
            .and_then(|_| self.compute(index))
            .and_then(|_| self.copy(handles[1], true));
        // Always give ownership back to D3D11, including after a launch error.
        let release = unsafe { (self.api.cuGraphicsUnmapResources)(2, handles.as_ptr(), NULL) };
        result?;
        check(release, "release textures")
    }
    fn compute(&self, index: usize) -> Result<()> {
        let [input, a, b, c, out] = self.memory;
        let variant = self.variants.get(index).context("invalid model index")?;
        let w = variant.parameters;
        // After producing rows [a,b) of layer k, layer k+1 can finish
        // [a-1,b-1). Ping-pong writes two layers later end at b-2,
        // leaving the two needed boundary rows intact. The final band
        // drains up to 12 rows. Out-of-image lanes return in the kernels.
        let step = BAND;
        let launch = |kernel: usize, cols: u32, args: &[u64]| {
            // The driver copies either four (i32) or eight (device pointer)
            // bytes from each little-endian argument slot at submission.
            let pointers: [*const c_void; 5] = std::array::from_fn(|i| {
                args.get(i)
                    .map_or(std::ptr::null(), |a| std::ptr::from_ref(a).cast())
            });
            unsafe {
                check(
                    (self.api.cuLaunchKernel)(
                        variant.functions[kernel],
                        cols,
                        if kernel == 1 {
                            step as u32 / 2
                        } else {
                            step as u32
                        },
                        1,
                        128,
                        1,
                        1,
                        0,
                        NULL,
                        pointers.as_ptr(),
                        NULL,
                    ),
                    "launch",
                )
            }
        };
        for row in (0i32..1080 + DELAY as i32).step_by(step) {
            launch(0, 15, &[input, a, row as u64])?;
            for i in 0..variant.depth - 2 {
                let (src, dst) = if i % 2 == 0 { (a, b) } else { (b, a) };
                launch(1, 15, &[src, dst, w, (row - i - 1) as u64, i as u64])?;
            }
            launch(2, 15, &[a, c, w, input, (row - variant.depth + 1) as u64])?;
            launch(3, 15, &[c, out, w, input, (row - variant.depth) as u64])?;
        }
        Ok(())
    }
}
