# The Door — evolução do Theo

## O que foi acrescentado nesta etapa
- Base de conhecimento editável no painel do proprietário.
- Cadastro de título, palavras-chave e resposta oficial.
- Publicar, editar, desativar, reativar e excluir orientações.
- Botão para importar as respostas iniciais já existentes no Theo, sem duplicar conteúdo.
- O chat consulta as orientações ativas do Firestore e usa as respostas locais iniciais como alternativa.
- O Theo recebe a seção atual do aplicativo e pode informar o contexto quando o usuário pergunta "aqui", "nesta tela" ou expressão semelhante.
- Dúvidas não reconhecidas continuam sendo encaminhadas ao moderador, sem inventar resposta.

## Onde administrar
No painel do proprietário, a seção **Base de conhecimento** aparece abaixo da Central de Suporte.

Para começar, clique em **Adicionar respostas iniciais do Theo**. Depois edite os textos e cadastre novas perguntas com palavras-chave separadas por vírgulas.

## Firestore
Nova coleção: `theo_knowledge`.
Cada documento contém `title`, `keywords` (array), `answer`, `active`, `createdAt` e `updatedAt`.

As regras atualizadas permitem leitura de artigos ativos aos usuários autenticados vinculados a condomínios ativos. Apenas o proprietário (`role: owner`, status ativo) pode criar, editar, desativar ou excluir artigos.

## Publicação
1. Faça backup do repositório atual.
2. Substitua os arquivos pelos arquivos deste pacote, mantendo o conteúdo de `The-Door-main/` na raiz do GitHub.
3. No Firebase Console → Firestore → Regras, substitua pelas regras completas deste pacote e publique.
4. Faça commit na branch `main` e aguarde o GitHub Actions.
5. Entre no painel de proprietário, importe as respostas iniciais e cadastre uma nova orientação de teste.
6. Abra o The Door com um usuário de condomínio e confirme que o Theo responde com o artigo publicado.
7. Desative o artigo e confirme que ele deixa de ser usado; uma pergunta não reconhecida deve continuar indo para a Central de Suporte.

## Limitações e segurança
- Esta etapa não adiciona IA generativa nem cobrança de API. O reconhecimento é por palavras-chave; a resposta é o texto aprovado pelo moderador.
- Não foi possível concluir `npm run build` neste ambiente porque a instalação das dependências excedeu o tempo disponível. A sintaxe JSX foi analisada e não apresentou erros de parsing. Confirme o build no GitHub Actions e teste com usuário comum e proprietário antes de liberar a todos.
- Não compartilhe credenciais do Firebase ou GitHub.
