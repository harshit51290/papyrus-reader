// Papyrus Reader — main binary entry point
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    papyrus_reader_lib::run();
}
