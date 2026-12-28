// Papyrus Reader — main binary entry point
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.len() == 1 {
        match papyrus_reader_lib::services::system::parse_command_line(&args) {
            cli if cli.action == papyrus_reader_lib::services::system::Action::Help
                && (args[0] == "--help" || args[0] == "-h") =>
            {
                println!("{}", papyrus_reader_lib::services::system::usage());
                return;
            }
            cli if cli.action == papyrus_reader_lib::services::system::Action::Version => {
                println!("{}", papyrus_reader_lib::services::system::version());
                return;
            }
            cli if cli.action == papyrus_reader_lib::services::system::Action::Open => {
                papyrus_reader_lib::services::system::remember_pending_open(cli.path);
            }
            _ => {}
        }
    } else if let Some(first_positional) = args.iter().find(|arg| !arg.starts_with('-')) {
        let parsed = papyrus_reader_lib::services::system::parse_command_line(
            std::slice::from_ref(first_positional),
        );
        if parsed.action == papyrus_reader_lib::services::system::Action::Open {
            papyrus_reader_lib::services::system::remember_pending_open(parsed.path);
        }
    }
    papyrus_reader_lib::run();
}
