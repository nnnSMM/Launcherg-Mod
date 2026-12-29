use windows::{
    core::{s, PCSTR},
    Win32::Graphics::Direct3D::{
        Fxc::{D3DCompile, D3DCOMPILE_OPTIMIZATION_LEVEL3},
        ID3DBlob,
    },
};

fn compile_shader(name: &str, source: &str, entry: PCSTR, target: PCSTR) {
    fn bytes(blob: &ID3DBlob) -> &[u8] {
        unsafe { std::slice::from_raw_parts(blob.GetBufferPointer().cast(), blob.GetBufferSize()) }
    }
    let (mut code, mut errors) = (None, None);
    let result = unsafe {
        D3DCompile(
            source.as_ptr().cast(),
            source.len(),
            None,
            None,
            None,
            entry,
            target,
            D3DCOMPILE_OPTIMIZATION_LEVEL3,
            0,
            &mut code,
            Some(&mut errors),
        )
    };
    if let Err(e) = result {
        let detail = errors.as_ref().map(|b| String::from_utf8_lossy(bytes(b)));
        panic!("compiling {name}: {e} {detail:?}");
    }
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    std::fs::write(out.join(name), bytes(&code.unwrap())).unwrap();
}

fn main() {
    // Keep shader compilation out of the hotkey-to-first-frame path.
    println!("cargo:rerun-if-changed=src/infrastructure/windowsimpl/upscale/filter.hlsl");
    println!("cargo:rerun-if-changed=src/infrastructure/windowsimpl/upscale/present.hlsl");
    println!("cargo:rerun-if-changed=src/infrastructure/windowsimpl/upscale/loop.hlsl");
    println!("cargo:rerun-if-changed=src/infrastructure/windowsimpl/upscale/loop2.hlsl");
    let filter = include_str!("src/infrastructure/windowsimpl/upscale/filter.hlsl");
    for n in [8, 16] {
        for (inputs, outputs) in [(1, n), (n, n), (n, 4)] {
            let source = format!("#define INPUTS {inputs}\n#define OUTPUTS {outputs}\n{filter}");
            compile_shader(
                &format!("filter-{inputs}-{outputs}.cso"),
                &source,
                s!("filterPixel"),
                s!("cs_5_0"),
            );
        }
    }
    let present = include_str!("src/infrastructure/windowsimpl/upscale/present.hlsl");
    compile_shader("fullscreen.cso", present, s!("fullscreen"), s!("vs_5_0"));
    compile_shader("display.cso", present, s!("display"), s!("ps_5_0"));
    compile_shader("rgb.cso", present, s!("displayRGB"), s!("ps_5_0"));
    compile_shader("packed.cso", present, s!("displayPacked"), s!("ps_5_0"));
    let recurrent = include_str!("src/infrastructure/windowsimpl/upscale/loop.hlsl");
    compile_shader(
        "compare.cso",
        &format!("#define COMPARE\n{recurrent}"),
        s!("compare"),
        s!("cs_5_0"),
    );
    compile_shader("encode.cso", recurrent, s!("encode"), s!("cs_5_0"));
    compile_shader("advance.cso", recurrent, s!("advance"), s!("cs_5_0"));
    compile_shader(
        "first.cso",
        &format!("#define FIRST\n{recurrent}"),
        s!("advance"),
        s!("cs_5_0"),
    );
    let double = include_str!("src/infrastructure/windowsimpl/upscale/loop2.hlsl");
    compile_shader("update2.cso", double, s!("update2"), s!("cs_5_0"));
    compile_shader("decode2.cso", double, s!("decode2"), s!("cs_5_0"));
    let first = format!("#define FIRST\n{double}");
    compile_shader("first2.cso", &first, s!("update2"), s!("cs_5_0"));
    compile_shader("preview2.cso", &first, s!("decode2"), s!("cs_5_0"));
    tauri_build::build()
}
