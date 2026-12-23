import React, { useState, useEffect } from 'react';
import api from '../services/api';
import { getErrorMessage } from '../services/api';

import { SubscriptionsTable } from '../components/SubscriptionsTable';
import { AddSubscriptionModal } from '../components/AddSubscriptionModal';
import { ReactivateSubscriptionModal } from '../components/ReactivateSubscriptionModal';

interface ISubscription {
  _id: string;
  clientId: string;
  planId?: {
    _id: string;
    name: string;
    amountKes: number;
    frequency: 'daily' | 'weekly' | 'monthly' | 'annually';
  } | null;
  ownerId: string;
  status: 'PENDING_ACTIVATION' | 'ACTIVE' | 'PAUSED' | 'CANCELLED' | 'EXPIRED' | 'FAILED' | 'SUSPENDED';
  startDate: string;
  nextBillingDate: string;
  notes?: string;
  suspendedAt?: string;
  gracePeriodEndsAt?: string;
}

const Subscriptions: React.FC = () => {
  const [subscriptions, setSubscriptions] = useState<ISubscription[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isAddSubModalOpen, setIsAddSubModalOpen] = useState(false);
  const [subscriptionToReactivate, setSubscriptionToReactivate] = useState<ISubscription | null>(null);

  const fetchSubscriptions = async () => {
    try {
      setError(null);
      const response = await api.get('/subscriptions');
      const subscriptionsData = Array.isArray(response.data)
        ? response.data
        : response.data?.data || [];
      setSubscriptions(subscriptionsData);
    } catch (err: any) {
      setError(getErrorMessage(err, 'Failed to fetch subscriptions.'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchSubscriptions();
  }, []);

  const handleSubscriptionAdded = () => {
    setIsAddSubModalOpen(false);
    fetchSubscriptions();
  };

  const handleReactivate = async (subscriptionId: string) => {
    try {
      await api.put(`/subscriptions/${subscriptionId}/reactivate`);
      setSubscriptionToReactivate(null);
      fetchSubscriptions();
    } catch (err: any) {
      setError(getErrorMessage(err, 'Failed to reactivate subscription.'));
    }
  };

  if (loading) {
    return <div className="text-center">Loading subscriptions...</div>;
  }

  if (error) {
    return <div className="p-4 text-sm text-red-400 bg-red-900 bg-opacity-50 rounded-lg border border-red-400">{error}</div>;
  }

  return (
    <div className="container mx-auto p-6 bg-primary-bg text-white">
      <div className="flex justify-between items-center mb-6">
        <h1 className="text-3xl font-bold">All Subscriptions</h1>
        <button
          onClick={() => setIsAddSubModalOpen(true)}
          className="px-4 py-2 text-sm font-medium text-white bg-main border border-transparent rounded-md shadow-sm hover:bg-blue-500 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-main"
        >
          New Subscription
        </button>
      </div>
      <SubscriptionsTable
        subscriptions={subscriptions}
        onCreateSubscription={() => setIsAddSubModalOpen(true)}
        onReactivate={(sub) => setSubscriptionToReactivate(sub)}
      />
      <AddSubscriptionModal
        isOpen={isAddSubModalOpen}
        onClose={() => setIsAddSubModalOpen(false)}
        onSuccess={handleSubscriptionAdded}
      />
      <ReactivateSubscriptionModal
        subscription={subscriptionToReactivate}
        onConfirm={handleReactivate}
        onClose={() => setSubscriptionToReactivate(null)}
      />
    </div>
  );
};

export default Subscriptions;