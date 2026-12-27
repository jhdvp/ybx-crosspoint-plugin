# Публикация Stock в Community Plugins

[Генератор Plugin Hub](https://github.com/crosspoint-reader/crosspoint-plugin-hub/blob/main/tools/build_catalog.py)
ищет каталог `*.crosspoint-plugin` **в корне дерева публичного стабильного тега**,
а не в `src/` и не в нашем `catalog.json`. Версия manifest должна совпадать с тегом.

На `main` каталог `ybx.crosspoint-plugin/` остаётся замороженным: ранее
сохранённые индексы 1.7.3 ссылаются на этот изменяемый URL. Свежие
версии находятся в `src/ybx.crosspoint-plugin/`; наш индекс указывает на
конкретный SHA. В **дереве релиза** только корневой каталог заменён точным
деревом из `src/`. Никаких изменений прошивки, сервера или старых тегов.

1. Взять полный SHA проверенного `main`, выполнить Python/Node CI с полной
   историей. Сверить версию и все семь файлов кандидата с принятым Stock.
2. Создать дерево и ZIP в чистой копии. Команда не трогает ветки и теги:
   ```sh
   python3 tools/prepare_hub_release.py --source "$SOURCE" --version "$VERSION" --output "$ZIP"
   ```
   Сохранить `release_tree`, `payload_tree` и SHA-256 ZIP. Для 1.7.5
   эталонный ZIP на ybx.app: `7992ecc8b4a8ffd013347c3c2143b2b3ade5efda867e31dad2dccc3d1440efe0`.
3. Только с разрешения на выпуск создать **отдельный** коммит (не мержить в
   main) с единственным родителем `$SOURCE` и деревом из квитанции:
   ```sh
   RELEASE=$(git commit-tree "$RELEASE_TREE" -p "$SOURCE" -m "Release Stock $VERSION for CrossPoint Plugin Hub")
   git diff --stat "$SOURCE" "$RELEASE"
   git push origin "$RELEASE:refs/tags/v$VERSION"
   gh release create "v$VERSION" "$ZIP" --verify-tag --title "YBX Stock $VERSION" --notes "Stock plugin for official CrossPoint."
   ```
   Старые теги не перемещать. Нужен **опубликованный** GitHub Release,
   не draft/prerelease; репозиторий должен иметь topic `crosspoint-plugin`.
4. С отдельной копии скачать релиз, проверить SHA-256 ZIP и все семь
   файлов по raw URL тега. После очередной индексации проверить запись YBX в
   официальном community-catalog: версия, tag base и поля файлов. До появления
   записи в индексе не объявлять обновление видимым на ридерах.
