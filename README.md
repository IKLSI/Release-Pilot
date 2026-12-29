<h1 align="center">Release Pilot</h1>

<p align="center">
  <strong>Une nouvelle version, en deux touches.</strong><br>
  Release Pilot change le numéro de version, crée le commit et le tag, puis pousse le tout.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/release-pilot"><img alt="Version sur npm" src="https://img.shields.io/npm/v/release-pilot.svg?color=cb3837"></a>
  <img alt="Node.js 24 ou 26" src="https://img.shields.io/badge/Node.js-24%20%7C%2026-5fa04e.svg">
  <img alt="Aucune dépendance" src="https://img.shields.io/badge/d%C3%A9pendances-0-ffd23f.svg">
</p>

<p align="center">
  <img alt="Menu de Release Pilot : on choisit entre correctif, fonctionnalité, version majeure et autre version" src="assets/menu.svg" width="640">
</p>

## Installation

Release Pilot demande Node.js 24 (à partir de 24.24.0) ou 26 (à partir de 26.15.1). Installez-le dans votre projet :

```bash
npm install -D release-pilot
```

Puis ajoutez un script à son `package.json` :

```json
{
  "scripts": {
    "release": "release-pilot"
  }
}
```

## Utilisation

```bash
npm run release
```

Choisissez avec <kbd>↑</kbd> <kbd>↓</kbd>, validez avec <kbd>Entrée</kbd>, puis confirmez. Pour une version précise, allez sur « Autre version… » et tapez le numéro.

Le menu n'est pas obligatoire :

| Commande                             | Effet                                     |
| ------------------------------------ | ----------------------------------------- |
| `npm run release -- patch`           | Correctif : `1.4.2` devient `1.4.3`       |
| `npm run release -- minor`           | Fonctionnalité : `1.4.2` devient `1.5.0`  |
| `npm run release -- major`           | Version majeure : `1.4.2` devient `2.0.0` |
| `npm run release -- 1.8.0`           | Version précise                           |
| `npm run release -- patch --yes`     | Sans confirmation (`-y`)                  |
| `npm run release -- patch --dry-run` | Simulation, rien n'est modifié (`-n`)     |

## Ce que fait Release Pilot

1. Il vérifie que le répertoire Git est propre et que la branche suit une branche distante.
2. Il change le numéro de version, sans toucher au reste du fichier.
3. Il crée le commit `🏷️ Release 1.5.0` et le tag `1.5.0`.
4. Il pousse la branche et ce tag ensemble : les deux passent, ou aucun.

**Si le commit échoue**, les fichiers retrouvent leur contenu d'origine. **Si le push échoue**, le commit et le tag restent en local, et Release Pilot affiche la commande à relancer.

## Configuration

Par défaut, Release Pilot met à jour `version` dans le `package.json` du dossier courant. Si la version est écrite ailleurs, créez un fichier `release-pilot.config.json` :

```json
{
  "jsonFiles": [
    { "path": "package.json", "key": "version" },
    { "path": "src/manifest.json", "key": "app.version" }
  ],
  "csFiles": [{ "path": "src/AppInfo.cs", "variable": "Version" }]
}
```

- `jsonFiles` : la clé à modifier dans un fichier JSON. Un point descend d'un niveau.
- `csFiles` : la constante à modifier dans un fichier C#, comme `const string Version = "1.4.2";`.

Tous ces fichiers doivent contenir la même version au départ, au format `a.b.c`.

## Développement

```bash
npm test
```

Les tests créent des dépôts Git temporaires et ne poussent jamais rien.

| Fichier         | Rôle                                   |
| --------------- | -------------------------------------- |
| `index.js`      | Versions, fichiers, Git et déroulement |
| `menu.js`       | Menu interactif et confirmation        |
| `index.test.js` | Tests de bout en bout                  |
