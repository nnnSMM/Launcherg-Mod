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
    println!("cargo:rerun-if-changed=src/infrastructure/windowsimpl/upscale/preview.hlsl");
    println!("cargo:rerun-if-changed=src/infrastructure/windowsimpl/upscale/color.hlsl");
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
    let double = concat!(
        include_str!("src/infrastructure/windowsimpl/upscale/color.hlsl"),
        include_str!("src/infrastructure/windowsimpl/upscale/loop2.hlsl")
    );
    compile_shader("update2.cso", double, s!("update2"), s!("cs_5_0"));
    compile_shader("decode2.cso", double, s!("decode2"), s!("cs_5_0"));
    for (name, define) in [
        ("first2", "FIRST"),
        ("second2", "SECOND"),
        ("feedback", "FEEDBACK"),
    ] {
        compile_shader(
            &format!("{name}.cso"),
            &format!("#define {define}\n{double}"),
            s!("update2"),
            s!("cs_5_0"),
        );
    }
    let preview = concat!(
        include_str!("src/infrastructure/windowsimpl/upscale/color.hlsl"),
        include_str!("src/infrastructure/windowsimpl/upscale/preview.hlsl")
    );
    for (n, size) in [(8, 5), (12, 5), (16, 3)] {
        let begin = format!("#define WIDTH {n}\n#define SIZE {size}\n#define BEGIN\n{preview}");
        let body = format!("#define WIDTH {n}\n#define SIZE 3\n{preview}");
        compile_shader(
            &format!("begin{n}.cso"),
            &begin,
            s!("feature"),
            s!("cs_5_0"),
        );
        compile_shader(&format!("core{n}.cso"), &body, s!("feature"), s!("cs_5_0"));
        compile_shader(&format!("finish{n}.cso"), &body, s!("finish"), s!("cs_5_0"));
    }
    compile_shader(
        "fused8.cso",
        &format!("#define FUSED\n#define WIDTH 8\n#define SIZE 3\n{preview}"),
        s!("finish"),
        s!("cs_5_0"),
    );
    compile_shader(
        "project16.cso",
        &format!("#define PROJECT\n#define BEGIN\n#define WIDTH 16\n#define SIZE 5\n{preview}"),
        s!("feature"),
        s!("cs_5_0"),
    );
    compile_shader(
        "guide8.cso",
        &format!("#define GUIDE\n#define PROJECT\n#define FUSED\n#define WIDTH 8\n#define SIZE 3\n{preview}"),
        s!("finish"),
        s!("cs_5_0"),
    );
    compile_shader(
        "project8.cso",
        &format!("#define PROJECT\n#define FUSED\n#define WIDTH 8\n#define SIZE 3\n{preview}"),
        s!("finish"),
        s!("cs_5_0"),
    );
    compile_shader(
        "feedback12.cso",
        &format!("#define FEEDBACK\n#define WIDTH 12\n#define SIZE 3\n{preview}"),
        s!("feature"),
        s!("cs_5_0"),
    );
    compile_shader(
        "direction.cso",
        &format!("#define DIRECTIONAL\n#define WIDTH 12\n#define SIZE 3\n{preview}"),
        s!("feature"),
        s!("cs_5_0"),
    );
    tauri_build::build()
}
