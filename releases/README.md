# Release archives

Each release archive is an npm package containing the compiled plugin, the
`dsh.bundle` patch, and the Python physical input service.

For DeepSeek Harness Desktop, install the `.tgz` from the Desktop **Plugins**
page and enable it. The bundled CLI is also supported after Desktop has been
opened once and fully quit.

On Windows, use the `dsh.cmd` under
`resources/runtime/cli/bin` inside the Desktop installation.

The matching `.sha256` file verifies the archive bytes. The `.release.json`
file records the package version, compatibility range, bundle entry point, and
supported installation commands.
