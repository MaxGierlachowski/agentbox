// An import that is no dependency of the package stays unresolved, as "@workspace/<name>".
const BOX =
  "^(apps/(agentbox|web|signin)/|(packages|@workspace)/(contract|infra|providers)(/|$)|@workspace/(agentbox|web|signin)(/|$))"
const CLOUD =
  "^(apps/(cloud|cloud-web|cloud-edge|cloud-relay|box-runner|landing)/|packages/cloud-|@workspace/(cloud|box-runner|landing))"

/** Module boundaries from docs/implementation-plan.md, section 5. */
module.exports = {
  forbidden: [
    {
      name: "web-only-uses-contract-spec-ui",
      comment: "The UI bundle must never pull in server code.",
      severity: "error",
      from: { path: "^apps/web" },
      to: { path: "^packages/(infra|engine|providers)|^apps/agentbox" },
    },
    {
      name: "infra-knows-no-providers",
      severity: "error",
      from: { path: "^packages/infra" },
      to: { path: "^packages/(engine|providers)|^apps/" },
    },
    {
      name: "engine-stays-generic",
      severity: "error",
      from: { path: "^packages/engine" },
      to: { path: "^packages/providers|^apps/" },
    },
    {
      name: "packages-do-not-import-apps",
      severity: "error",
      from: { path: "^packages/" },
      to: { path: "^apps/" },
    },
    {
      name: "box-imports-no-cloud",
      comment: "Box and cloud code only share the design (docs/plan/cloud-saas.md).",
      severity: "error",
      from: { path: BOX },
      to: { path: CLOUD },
    },
    {
      name: "cloud-imports-no-box",
      // The demo on the website is the app itself, so its build script reads which version to pack.
      comment: "The other direction of box-imports-no-cloud.",
      severity: "error",
      from: { path: CLOUD, pathNot: "^apps/landing/scripts/demo\\.ts$" },
      to: { path: BOX, pathNot: "^apps/web/" },
    },
    {
      name: "cloud-imports-no-box-console",
      // "@/" is the own app everywhere, but tsconfig.json here can only name one: apps/web.
      comment: "Part of cloud-imports-no-box.",
      severity: "error",
      from: { path: CLOUD },
      to: { path: "^apps/web/", dependencyTypesNot: ["aliased-tsconfig-paths"] },
    },
    {
      name: "shared-design-knows-neither",
      comment: "Box and cloud both use the design, so it depends on nothing else in the repo.",
      severity: "error",
      from: { path: "^packages/(ui|ace)/" },
      to: { path: `${BOX}|${CLOUD}` },
    },
    {
      name: "cloud-web-only-uses-cloud-contract-ui",
      severity: "error",
      from: { path: "^apps/cloud-web" },
      to: { path: "^apps/cloud/|^packages/(cloud-db|infra|providers)|^apps/agentbox" },
    },
    { name: "no-circular", severity: "error", from: {}, to: { circular: true } },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: "(\\.next|out|dist|\\.build)/" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "default"] },
  },
}
