import { readFileSync, writeFileSync } from "node:fs";

const packageJsonPath = new URL("../../package.json", import.meta.url);
const source = readFileSync(packageJsonPath, "utf8");
const packageJson = JSON.parse(source);
const postgresVersion = packageJson.devDependencies?.["@prisma/orm-postgres"];
const toolchainVersion = packageJson.devDependencies?.["@prisma/orm-toolchain"];

if (!postgresVersion || !toolchainVersion) {
  throw new Error("Expected both Prisma packages in devDependencies.");
}

if (postgresVersion !== toolchainVersion) {
  throw new Error(
    `Prisma package versions do not match: orm-postgres ${postgresVersion}, orm-toolchain ${toolchainVersion}. Refusing to update the peer dependency.`,
  );
}

const prismaPeers = Object.keys(packageJson.peerDependencies ?? {}).filter((key) =>
  key.startsWith("@prisma/orm-"),
);
const prismaDevs = Object.keys(packageJson.devDependencies ?? {}).filter((key) =>
  key.startsWith("@prisma/orm-"),
);
const outdatedPeer = prismaPeers.find(
  (key) => packageJson.peerDependencies[key] !== postgresVersion,
);
const outdatedDev = prismaDevs.find(
  (key) => packageJson.devDependencies[key] !== postgresVersion,
);

if (outdatedPeer || outdatedDev) {
  const oldVersion = outdatedPeer
    ? packageJson.peerDependencies[outdatedPeer]
    : undefined;

  for (const key of prismaPeers) {
    packageJson.peerDependencies[key] = postgresVersion;
  }
  for (const key of prismaDevs) {
    packageJson.devDependencies[key] = postgresVersion;
  }
  const indent = /^\t/m.test(source) ? "\t" : "  ";
  writeFileSync(packageJsonPath, `${JSON.stringify(packageJson, null, indent)}\n`);
  console.log(`Updated package.json to use Prisma @prisma/orm-*@${postgresVersion}.`);

  if (oldVersion) {
    const readmePath = new URL("../../README.md", import.meta.url);
    const readme = readFileSync(readmePath, "utf8");
    const newReadme = readme.replaceAll(
      oldVersion,
      postgresVersion,
    );
    writeFileSync(readmePath, newReadme);
    console.log(`Updated README.md to use @prisma/orm-postgres@${postgresVersion}.`);
  }
}
else {
  console.log(`Versions already in sync: ${postgresVersion}.`);
}
