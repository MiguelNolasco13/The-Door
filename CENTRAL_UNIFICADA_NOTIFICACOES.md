# The Door — Central Unificada de Notificações

## Recursos adicionados
- Botão flutuante "Central" no canto inferior direito, acima do suporte Theo.
- Contador que soma avisos de encomendas/cartas aguardando envio, chamados de suporte em aberto/respondidos e solicitações de revisão de fotos.
- Painel compacto com cartões por categoria e atalhos para a Central de Avisos existente e para o chat Theo.
- Leitura em tempo real dos chamados do próprio usuário.
- Leitura em tempo real do documento de revisão de fotos `condominios/{condominioId}/fotos_limpeza/solicitacao_atual`.
- Leitura opcional de comunicados ativos em `condominios/{condominioId}/avisos`, para futura publicação administrativa.
- Estilo responsivo em desktop e celular, mantendo a identidade escura/dourada do The Door.

## Segurança Firestore
O arquivo `firestore.rules` inclui regras de leitura para os avisos e para o documento de revisão de fotos:
- Usuários ativos do condomínio podem ler avisos e revisão de fotos do próprio condomínio.
- Apenas o proprietário da plataforma pode criar, alterar ou excluir avisos e documentos de revisão de fotos.
- Chamados de suporte e base de conhecimento mantêm as regras já existentes na versão anterior.

## Observações
- O cartão de encomendas/cartas representa a fila atual de notificações que já existia no aplicativo.
- O cartão de suporte apresenta chamados em aberto e respostas disponíveis ao usuário.
- O cartão de fotos só aparece quando o documento de solicitação existe com status `pending`, `approved` ou `processing`.
- O painel pode exibir comunicados ativos se documentos forem publicados na coleção `avisos` do condomínio. Esta atualização não cria uma tela de composição/publicação de comunicados; isso pode ser adicionado em etapa posterior.
- Esta central é uma interface unificada, não um serviço de push notification do sistema operacional. O painel atualiza enquanto o aplicativo está aberto e conectado ao Firestore.

## Publicação
1. Faça backup da versão atual do GitHub.
2. Extraia este ZIP e envie o conteúdo da pasta `The-Door-main/` para a raiz do repositório.
3. No Firebase Console → Firestore → Regras, substitua pelas regras completas deste ZIP e publique.
4. Faça commit na branch `main`.
5. Aguarde o GitHub Actions concluir e teste com um usuário comum.
6. Teste uma encomenda aguardando aviso, um chamado do Theo e, se houver, um documento de revisão de fotos.

## Homologação
O ZIP foi gerado e a integridade do arquivo foi verificada. Não foi possível executar o build completo nem testar contra o Firebase real neste ambiente porque as dependências não estão instaladas. Homologue em contas de teste antes de liberar a atualização para todos os condomínios.
