import React from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useWebsite } from '../context/WebsiteContext';
import { ArticlePreviewOverlayModal } from '../components/content/ArticlePreviewOverlayModal';

export const ArticlePreviewPage = () => {
  const { articleId } = useParams();
  const navigate = useNavigate();
  const { activeWebsite } = useWebsite();
  const websiteId = activeWebsite?.id || activeWebsite?._id || null;

  return (
    <ArticlePreviewOverlayModal
      isOpen={true}
      articleId={articleId}
      websiteId={websiteId}
      onClose={() => navigate(articleId ? `/content-studio/${articleId}/edit` : '/content-studio')}
    />
  );
};
