# Suporte Theo — atualização do The Door

## Funcionalidades incluídas
- Botão flutuante de suporte no canto inferior direito do aplicativo.
- Janela de conversa com personagem Theo e apresentação automática.
- Respostas automáticas por palavras-chave, usando uma base inicial de orientações sobre as funções do The Door.
- Perguntas rápidas para cadastro de encomendas, baixa, moradores, correspondências, WhatsApp, histórico e fotos.
- Quando a base não reconhece a dúvida, o sistema cria um chamado no Firestore e avisa o usuário que encaminhou ao moderador.
- Painel do proprietário com Central de Suporte, contador de novas mensagens e aviso “Mensagem recebida!”.
- Identificação do usuário, e-mail, condomínio, pergunta e data/hora.
- O moderador pode responder no painel; a resposta aparece no chat do usuário.
- Estados do chamado: Aguardando resposta, Respondido e Encerrado.
- O usuário só consegue consultar seus próprios chamados; somente o proprietário da plataforma pode consultar, responder e encerrar chamados.

## Como os chamados são armazenados
Coleção Firestore: `suporte_tickets`.
Cada documento contém o UID e e-mail do usuário, condomínio, pergunta, status, datas e resposta do moderador.

## Limitação importante
As respostas automáticas atuais são uma base inicial local por palavras-chave, não um modelo de IA generativa nem uma integração com API de IA. O Theo responde aos assuntos cadastrados e encaminha dúvidas não reconhecidas ao moderador. Para ampliar a base ou permitir edição pelo painel, será necessária uma próxima etapa de gestão de artigos/FAQ. Não há cobrança de API de IA nesta implementação.

## Publicação
1. Faça backup da versão atual do repositório GitHub.
2. Substitua os arquivos do repositório pelos arquivos deste ZIP (conteúdo da pasta `The-Door-main/` na raiz do repositório).
3. No Firebase Console → Firestore Database → Regras, publique o conteúdo atualizado de `firestore.rules`.
4. Faça commit na branch `main`.
5. Acompanhe GitHub → Actions até o workflow de Pages concluir com sucesso.
6. Teste com um usuário comum e com o proprietário: abra o suporte, envie uma dúvida conhecida, depois uma dúvida desconhecida, confira o chamado no painel, responda e confirme que a resposta chega ao chat do usuário.

## Homologação
Este pacote foi gerado a partir do ZIP enviado pelo usuário. Não foi possível executar `npm run build` nem testar com Firebase real neste ambiente, pois as dependências não estavam instaladas. Homologue em ambiente de teste antes de substituir a versão ativa.


## Identidade visual do Theo
- O avatar oficial enviado pelo usuário foi incluído em `public/theo-avatar.jpg`.
- O avatar aparece no botão flutuante e no cabeçalho da conversa, além do destaque da Central de Suporte no painel do proprietário.
- A Central foi reorganizada com faixa dourada, cartão de boas-vindas, aviso destacado de mensagem recebida, resumo de chamados e caixa de entrada.
