import { DRAFT_TOOL, PICTURES_LIMIT, TEXT_LIMIT, type Services } from './service.ts';

// The member tool for writing a send card to a service member. A member only writes the draft: the user sees the
// estimate and is the only one who can send it.
export const serviceTools = (services: Services) => [
  {
    name: DRAFT_TOOL,
    description:
      'Write a send card for one of this project\'s service members (a service the user registered, such as one that makes 3D models): what to send it, and pictures of the project to go with it. ' +
      'It is NOT sent: the user sees the card with an estimate of what it costs, may change it, and is the only one who can send it (also while they are away). ' +
      'Each send costs the user money, so write it carefully, once. For a service member who works by hand it becomes the draft of an asset order instead: the user starts it, makes it in an outside program, and accepts the files. If there is no such service, LUDYN says which there are.',
    inputSchema: {
      type: 'object',
      properties: {
        service: { type: 'string', description: 'The service member\'s name.' },
        text: { type: 'string', description: `What to ask the service for. At most ${TEXT_LIMIT} characters.` },
        pictures: { type: 'array', items: { type: 'string' }, description: `Up to ${PICTURES_LIMIT} pictures (png, jpg, webp, gif) to send with it, as paths relative to the project folder.` },
      },
      required: ['service', 'text'],
    },
    run: (memberId: string, args: Record<string, unknown>) => services.drafted(memberId, args),
  },
];
