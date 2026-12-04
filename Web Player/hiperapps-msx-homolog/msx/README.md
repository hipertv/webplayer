# Media Station X — JSON inicial de laboratório

A API Python do laboratório publica dinamicamente:

- `/msx/start.json`
- `/msx/menu.json`
- `/msx/home.json`
- `/msx/live.json`
- `/msx/movies.json`
- `/msx/series.json`
- `/msx/favorites.json`

Esses JSONs têm estrutura inicial compatível com o guia MSX, mas páginas contêm apenas demonstração, não player nem identificação persistente por TV.

**Não configure o Media Station X de um cliente para acessar o endereço `127.0.0.1` do seu computador; não funcionará em uma TV remota.** O teste integrado em TV exige uma implantação separada em HTTPS com DNS de homologação e autenticação, depois dos testes da API.

Referência: https://benzac-de.github.io/msx-knowledge-base/reference/json-building-guide.html
