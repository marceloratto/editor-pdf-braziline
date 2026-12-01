# Editor de PDF · Braziline

Programa para uso interno da Braziline.

Editor de PDF que roda no navegador (Edge ou Chrome) e pode ser instalado como programa no Windows.
Os PDFs são abertos e alterados no próprio computador: nenhum arquivo é enviado para a internet.

## O que faz

- Apaga palavras ou áreas de verdade (o conteúdo sai do arquivo, não fica só coberto).
- Troca um texto clicando na palavra; busca e substitui em todas as folhas.
- Insere texto, nota, nuvem de revisão, seta, retângulo, marca-texto, carimbos, assinaturas e imagens.
- Insere linhas em branco ou remove uma faixa, e o resto da folha acompanha.
- Gira, exclui, duplica, reordena, junta e extrai folhas.
- Abre pranchas grandes (A0, A1) leves, com zoom até 6400%.

## Como publicar

Coloque o conteúdo desta pasta num repositório do GitHub e ative o GitHub Pages
(Settings → Pages → Branch `main`, pasta `/ (root)`). Abra o endereço no Edge ou no Chrome
e clique em **Instalar**.

## Código e licenças

- O código-fonte do editor está na pasta `fonte/` (para montar: `node build.mjs`, com o pacote `mupdf` instalado).
- Usa o MuPDF (Artifex Software), sob a licença AGPL-3.0 — veja `LICENSE.txt`.
- Letras Figtree e Barlow, sob a licença SIL Open Font (`fonts/`).
