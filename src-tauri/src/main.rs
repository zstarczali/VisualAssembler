#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // started by an MCP client: a stdio bridge to the running VA, without a window
    if std::env::args().nth(1).as_deref() == Some("--mcp") {
        return c64_visual_assembler_lib::run_mcp_bridge();
    }
    c64_visual_assembler_lib::run()
}
