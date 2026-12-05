interface WorkspacePackage {
  readonly name: string;
  readonly dir: string;
  readonly deps: ReadonlyArray<string>;
}

export function readWorkspace(): Array<WorkspacePackage>;

export function decide(
  files: ReadonlyArray<string> | null,
  packages: ReadonlyArray<WorkspacePackage>,
  full: boolean,
): {
  affected: Array<string>;
  outputs: {
    typecheck: boolean;
    build: boolean;
    desktop_launch: boolean;
    rust: boolean;
    release_smoke: boolean;
    mobile_native: boolean;
  };
};
