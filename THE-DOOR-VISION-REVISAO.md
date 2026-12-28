# The Door Vision — revisão de destinatário e unidade

## Fluxo desta evolução
1. A leitura geral identifica dados da etiqueta.
2. A segunda leitura por regiões sugere possíveis anotações de bloco/apartamento.
3. O bloco e apartamento são usados para localizar os moradores daquela unidade.
4. O nome impresso é comparado com o nome cadastrado e com eventuais nomes alternativos já autorizados.
5. Se o nome for diferente, o operador precisa confirmar diretamente com o morador que ele aguarda a encomenda.
6. Somente após a confirmação do operador a identificação é concluída.
7. O nome alternativo só é salvo quando o operador marca expressamente essa opção.

## Salvaguardas
- O OCR não confirma por si só que um texto é manuscrito.
- Nenhum morador é selecionado automaticamente por semelhança de nome quando há uma unidade identificada.
- Divergência de unidade impede a confirmação.
- A IA não registra automaticamente uma encomenda nem envia mensagens.
- O envio ao morador continua dependendo da ação manual do operador no WhatsApp.

## Validação
O ZIP foi verificado quanto à integridade. O build Vite ainda não foi executado porque as dependências npm não estavam disponíveis e a tentativa de instalação foi interrompida por limite de execução. É necessário executar `npm install` e `npm run build` em ambiente com dependências disponíveis antes da publicação.


## Evolução: leitura complementar de códigos
- Incluída leitura nativa de QR Codes e códigos de barras na foto da etiqueta, quando o navegador oferece suporte à API BarcodeDetector.
- Os valores lidos são exibidos para conferência, com indicação do formato.
- Um padrão de rastreio reconhecido no código pode preencher o campo como sugestão, mas exige conferência do operador.
- Se OCR e código de barras divergirem, o The Door exibe os dois valores e alerta para revisão; não escolhe silenciosamente.
- Em navegadores sem suporte, a leitura OCR continua funcionando e a interface informa a limitação.
- Não registra encomenda automaticamente e não envia mensagem ao morador.


## Correção: salvamento de fotos e formulário de recebimento
- O envio tenta primeiro o Firebase Storage.
- Se Storage estiver indisponível ou negar o envio, a foto é redimensionada/comprimida e salva em documento separado em `condominios/{condominioId}/fotos/{categoria}_{id}`.
- A referência da foto fica no registro principal; a imagem é carregada novamente ao sincronizar os dados.
- As regras do Firestore incluem acesso de membros ativos do próprio condomínio à subcoleção `fotos`.
- Os botões flutuantes Central e Theo ficam ocultos enquanto o modal de recebimento está aberto.
- O erro de salvamento passa a exibir o código/motivo para facilitar diagnóstico.
