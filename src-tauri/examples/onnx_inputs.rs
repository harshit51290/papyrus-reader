//! Prints the real input and output names of a Kokoro ONNX file.
//!
//! A throwaway. The point is that the input names are a property of the model
//! file, not of anything we assume: the synthesis code was written against
//! documentation and had never been run, so it fed the graph names the model
//! does not declare. Guessing from the protobuf strings is not good enough.
//!
//! ```text
//! cargo run --release --example onnx_inputs -- path/to/kokoro.onnx
//! ```

fn main() {
    let path = std::env::args()
        .nth(1)
        .expect("pass the path to a .onnx file");

    let environment = ort::init().with_name("probe").build().expect("init");
    let session = ort::session::Session::builder(&environment)
        .expect("builder")
        .with_intra_threads(1)
        .expect("threads")
        .commit_from_file(&path)
        .expect("the model must load");

    println!("inputs:");
    for input in session.inputs().iter() {
        println!("  {}  {:?}", input.name(), input);
    }
    println!("outputs:");
    for output in session.outputs().iter() {
        println!("  {}  {:?}", output.name(), output);
    }
}
